import { Transcript, detectTrigger, type Trigger, type Utterance } from "./lib/transcript";
import { loadSettings, DEFAULT_SETTINGS, type AnalyzeRequest, type AnalyzeResponse, type Reason, type Settings, type Suggestion } from "./lib/types";
import { Overlay } from "./overlay";

// ---- Meet DOM -----------------------------------------------------------
// Meet's class names are obfuscated and change often; lean on ARIA labels.
// English UI only for now.

const inCall = () => !!document.querySelector('[aria-label*="leave call" i]');

function captionRegion(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="region"][aria-label*="caption" i]');
}

function turnOnCaptions(): boolean {
  const btn = document.querySelector<HTMLElement>('button[aria-label*="turn on captions" i]');
  btn?.click();
  return !!btn;
}

/**
 * A caption block is the smallest element whose text is "Speaker\nwords…".
 * Finding it by shape instead of class keeps us working across Meet redesigns.
 */
function readBlocks(region: HTMLElement): { el: HTMLElement; speaker: string; text: string }[] {
  const out: { el: HTMLElement; speaker: string; text: string }[] = [];
  const walk = (el: HTMLElement) => {
    const lines = el.innerText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;
    const childHits = [...el.children].filter(
      (c): c is HTMLElement => c instanceof HTMLElement && c.innerText.split("\n").filter((l) => l.trim()).length >= 2,
    );
    if (childHits.length) return childHits.forEach(walk);
    const [speaker, ...rest] = lines;
    if (speaker.length <= 60) out.push({ el, speaker, text: rest.join(" ") });
  };
  [...region.children].forEach((c) => c instanceof HTMLElement && walk(c));
  return out;
}

const meetingTitle = () => document.title.replace(/^Meet\s*[-–]\s*/i, "").trim();

// ---- Session ------------------------------------------------------------

const PAUSE_MS = 1300; // speaker silent this long = they finished a thought
const QUESTION_COOLDOWN_MS = 10_000;

class Session {
  transcript = new Transcript();
  overlay: Overlay;
  settings: Settings = DEFAULT_SETTINGS;

  private observer: MutationObserver | null = null;
  private observedRegion: HTMLElement | null = null;
  private tick = 0;
  private captionTries = 0;
  private lastCaptionTry = 0;
  private checked = new Map<number, string>(); // utterance id -> text already checked for triggers
  private lastQuestionAt = 0;
  private lastAnalyzedSize = -1;
  private lastAnalyzedAt = Date.now();
  private seq = 0;
  private inFlight = 0;
  private hideStyle: HTMLStyleElement | null = null;

  constructor(settings: Settings) {
    this.settings = settings;
    this.overlay = new Overlay({
      onAsk: () => this.ask("manual"),
      onOpenOptions: () => chrome.runtime.sendMessage({ type: "openOptions" }),
    });
    this.applySettings();
    this.tick = window.setInterval(() => this.onTick(), 500);
  }

  applySettings() {
    if (this.settings.hideMeetCaptions && !this.hideStyle) {
      this.hideStyle = document.createElement("style");
      this.hideStyle.textContent = `[role="region"][aria-label*="aption" i]{opacity:0!important;pointer-events:none!important}`;
      document.head.append(this.hideStyle);
    } else if (!this.settings.hideMeetCaptions && this.hideStyle) {
      this.hideStyle.remove();
      this.hideStyle = null;
    }
    this.overlay.setNeedsKey(!this.settings.apiKey);
  }

  destroy() {
    clearInterval(this.tick);
    this.observer?.disconnect();
    this.hideStyle?.remove();
    this.overlay.destroy();
  }

  private onTick() {
    this.attachCaptions();
    this.checkLatestForTrigger();
    const every = this.settings.coachEverySec * 1000;
    if (every > 0 && Date.now() - this.lastAnalyzedAt > every && this.transcript.size !== this.lastAnalyzedSize) {
      this.ask("periodic");
    }
  }

  private attachCaptions() {
    const region = captionRegion();
    if (!region) {
      this.observer?.disconnect();
      this.observedRegion = null;
      // Captions are our only input. Try turning them on a few times, then leave it to the user.
      const now = Date.now();
      if (this.settings.autoCaptions && this.captionTries < 3 && now - this.lastCaptionTry > 4000 && turnOnCaptions()) {
        this.captionTries++;
        this.lastCaptionTry = now;
      }
      this.overlay.setStatus("captions-off");
      return;
    }
    if (region === this.observedRegion) return;
    this.observer?.disconnect();
    this.observedRegion = region;
    this.overlay.setStatus("listening", this.transcript.size);
    let queued = false;
    this.observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; this.readCaptions(); }, 200);
    });
    this.observer.observe(region, { childList: true, subtree: true, characterData: true });
    this.readCaptions();
  }

  private readCaptions() {
    if (!this.observedRegion) return;
    for (const b of readBlocks(this.observedRegion)) this.transcript.upsert(b.el, b.speaker, b.text);
    this.overlay.setStatus("listening", this.transcript.size);
  }

  private checkLatestForTrigger() {
    const u: Utterance | undefined = this.transcript.all().at(-1);
    if (!u || Date.now() - u.updatedAt < PAUSE_MS) return;
    if (this.checked.get(u.id) === u.text) return;
    this.checked.set(u.id, u.text);
    const t = detectTrigger(u, this.settings.names);
    if (!t) return;
    if (t.kind === "question") {
      if (Date.now() - this.lastQuestionAt < QUESTION_COOLDOWN_MS) return;
      this.lastQuestionAt = Date.now();
    }
    if (t.kind === "mention") {
      // Names are unambiguous: ping now, fill in the suggestion when Claude answers.
      this.overlay.showHeadline(`${t.speaker} mentioned you`);
      this.ping(`${t.speaker} mentioned you`, t.text);
    }
    this.ask(t.kind, t);
  }

  async ask(reason: Reason, trigger?: Trigger) {
    if (reason === "periodic" && this.inFlight) return;
    const mine = ++this.seq;
    this.inFlight++;
    this.lastAnalyzedAt = Date.now();
    this.lastAnalyzedSize = this.transcript.size;
    if (reason !== "periodic") this.overlay.setThinking(true);

    const req: AnalyzeRequest = {
      type: "analyze",
      reason,
      trigger: trigger && { speaker: trigger.speaker, text: trigger.text },
      transcript: this.transcript.render(),
      meetingTitle: meetingTitle(),
    };
    let res: AnalyzeResponse;
    try {
      res = await chrome.runtime.sendMessage(req);
    } catch (e) {
      res = { ok: false, error: `Extension error: ${e}` };
    } finally {
      this.inFlight--;
    }
    if (mine !== this.seq) return; // a newer request superseded this one
    this.overlay.setThinking(false);

    if (!res.ok) {
      if (reason !== "periodic") this.overlay.showError(res.error);
      return;
    }
    this.show(res.suggestion, reason);
  }

  private show(s: Suggestion, reason: Reason) {
    const quiet = !s.respond_now && !s.suggested_reply && !s.talking_points.length && !s.coaching;
    if (quiet && reason === "periodic") return; // nothing worth interrupting for
    this.overlay.showSuggestion(s);
    // Mentions already pinged; manual asks are already being looked at.
    if (s.respond_now && reason !== "manual" && reason !== "mention") this.ping(s.headline || "Your turn to respond", s.suggested_reply);
  }

  private ping(title: string, message: string) {
    this.overlay.flash();
    if (this.settings.sound) chime();
    if (document.hidden || !document.hasFocus()) {
      chrome.runtime.sendMessage({ type: "notify", title, message: message.slice(0, 180) });
    }
  }
}

function chime() {
  try {
    const ctx = new AudioContext();
    const now = ctx.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, now + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.12, now + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.35);
      o.connect(g).connect(ctx.destination);
      o.start(now + i * 0.12);
      o.stop(now + i * 0.12 + 0.4);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch {
    // No audio is fine; the visual ping still fires.
  }
}

// ---- Lifecycle ----------------------------------------------------------

let session: Session | null = null;

async function poll() {
  const live = inCall();
  if (live && !session) session = new Session(await loadSettings());
  if (!live && session) { session.destroy(); session = null; }
}
setInterval(poll, 2000);
poll();

chrome.storage.onChanged.addListener(async () => {
  if (!session) return;
  session.settings = await loadSettings();
  session.applySettings();
});

chrome.runtime.onMessage.addListener((msg: { type: string; command?: string }) => {
  if (msg.type !== "command" || !session) return;
  if (msg.command === "ask") session.ask("manual");
  if (msg.command === "toggle") session.overlay.toggle();
});
