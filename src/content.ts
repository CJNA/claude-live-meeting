import { Transcript, detectTrigger, type Trigger, type Utterance } from "./lib/transcript";
import {
  loadSettings, DEFAULT_SETTINGS,
  type AnalyzeRequest, type AnalyzeResponse, type Reason, type Settings, type Suggestion, type SyncResponse,
} from "./lib/types";
import { detectPlatform, type Platform } from "./platforms";
import { Overlay, type Mode } from "./overlay";

const PAUSE_MS = 1300; // speaker silent this long = they finished a thought
const QUESTION_COOLDOWN_MS = 10_000;
const SESSION_REPLY_TIMEOUT_MS = 45_000;

class Session {
  transcript = new Transcript();
  overlay: Overlay;
  settings: Settings = DEFAULT_SETTINGS;

  private observer: MutationObserver | null = null;
  private observedRoot: HTMLElement | null = null;
  private timers: number[] = [];
  private captionTries = 0;
  private lastCaptionTry = 0;
  private checked = new Map<number, string>(); // utterance id -> text already checked for triggers
  private lastQuestionAt = 0;
  private hideStyle: HTMLStyleElement | null = null;

  // Claude Code session, via the local bridge
  private attached = false;
  private cursor = 0;
  private firstSync = true;
  private lastSyncAt = 0;
  private syncing = false;
  private outbox: { kind: string; speaker: string; text: string }[] = [];
  private waitingSince = 0;

  // Direct API fallback
  private lastAnalyzedSize = -1;
  private lastAnalyzedAt = Date.now();
  private seq = 0;
  private inFlight = 0;

  constructor(private platform: Platform, settings: Settings) {
    this.settings = settings;
    this.overlay = new Overlay({ onAsk: () => this.ask("manual") });
    this.applySettings();
    this.timers.push(window.setInterval(() => this.onTick(), 500));
    this.timers.push(window.setInterval(() => this.sync(), 1000));
    this.sync();
  }

  private get mode(): Mode {
    if (this.attached) return "session";
    return this.settings.apiKey ? "api" : "none";
  }

  applySettings() {
    if (this.settings.hideMeetCaptions && !this.hideStyle) {
      this.hideStyle = document.createElement("style");
      this.hideStyle.textContent = this.platform.hideCaptionsCss;
      document.head.append(this.hideStyle);
    } else if (!this.settings.hideMeetCaptions && this.hideStyle) {
      this.hideStyle.remove();
      this.hideStyle = null;
    }
    this.overlay.setMode(this.mode);
  }

  destroy() {
    this.timers.forEach(clearInterval);
    this.observer?.disconnect();
    this.hideStyle?.remove();
    this.overlay.destroy();
    this.sync(true);
  }

  private onTick() {
    this.attachCaptions();
    this.checkLatestForTrigger();
    if (this.waitingSince && Date.now() - this.waitingSince > SESSION_REPLY_TIMEOUT_MS) {
      this.waitingSince = 0;
      this.overlay.setThinking(false);
    }
    const every = this.settings.coachEverySec * 1000;
    if (this.mode === "api" && every > 0 && Date.now() - this.lastAnalyzedAt > every && this.transcript.size !== this.lastAnalyzedSize) {
      this.ask("periodic");
    }
  }

  // ---- Captions ---------------------------------------------------------

  private attachCaptions() {
    const root = this.platform.captionRoot();
    if (!root) {
      this.observer?.disconnect();
      this.observedRoot = null;
      // Captions are our only input. Try turning them on a few times, then leave it to the user.
      const now = Date.now();
      if (this.settings.autoCaptions && this.captionTries < 3 && now - this.lastCaptionTry > 4000 && this.platform.turnOnCaptions()) {
        this.captionTries++;
        this.lastCaptionTry = now;
      }
      this.overlay.setStatus({ captionsOff: this.platform.captionsOffHint });
      return;
    }
    if (root === this.observedRoot) return;
    this.observer?.disconnect();
    this.observedRoot = root;
    let queued = false;
    this.observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      setTimeout(() => { queued = false; this.readCaptions(); }, 200);
    });
    this.observer.observe(root, { childList: true, subtree: true, characterData: true });
    this.readCaptions();
  }

  private readCaptions() {
    if (!this.observedRoot) return;
    for (const b of this.platform.readBlocks(this.observedRoot)) this.transcript.upsert(b.el, b.speaker, b.text);
    this.overlay.setStatus({ lines: this.transcript.size });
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

  // ---- Asking Claude ----------------------------------------------------

  async ask(reason: Reason, trigger?: Trigger) {
    if (this.mode === "session") {
      if (reason === "periodic") return; // the session decides for itself when to coach
      this.outbox.push({
        kind: reason === "manual" ? "ask" : reason,
        speaker: trigger?.speaker ?? "",
        text: trigger?.text ?? "",
      });
      this.waitingSince = Date.now();
      this.overlay.setThinking(true, "Your Claude session is thinking…");
      this.sync();
      return;
    }
    if (this.mode === "none") {
      if (reason === "manual") {
        this.overlay.showError("No Claude attached. Type /mc in Claude Code, or add an API key in options.");
      }
      return;
    }
    await this.askApi(reason, trigger);
  }

  /** Swap captions and triggers with the local bridge; collect replies from the Claude session. */
  private async sync(ended = false) {
    if (this.syncing && !ended) return;
    this.syncing = true;
    const since = this.lastSyncAt;
    const startedAt = Date.now();
    const utterances = this.transcript.all()
      .filter((u) => u.updatedAt >= since)
      .map((u) => ({ id: u.id, speaker: u.speaker, text: u.text, ts: u.updatedAt }));
    const triggers = this.outbox.splice(0);
    let res: SyncResponse;
    try {
      res = await chrome.runtime.sendMessage({
        type: "sync",
        body: {
          meeting: { id: this.platform.meetingId(), platform: this.platform.label, title: this.platform.title() },
          utterances, triggers, ended, after: this.cursor,
        },
      });
    } catch {
      res = { ok: false };
    }
    this.syncing = false;
    if (!res?.ok) {
      // Bridge not running. Keep the triggers only if a session was attached a moment ago.
      if (this.attached) this.outbox.unshift(...triggers);
      this.setAttached(false);
      return;
    }
    // A restarted bridge has lost earlier captions: send the whole transcript next time.
    this.lastSyncAt = res.lines < this.transcript.size ? 0 : startedAt;
    this.setAttached(res.attached);
    const fresh = this.firstSync ? [] : res.suggestions; // don't replay cards from before this page loaded
    this.firstSync = false;
    this.cursor = res.cursor;
    for (const s of fresh) {
      this.waitingSince = 0;
      this.overlay.setThinking(false);
      this.show(s, "session");
    }
  }

  private setAttached(on: boolean) {
    if (on === this.attached) return;
    this.attached = on;
    this.overlay.setMode(this.mode);
    if (!on && this.waitingSince) {
      this.waitingSince = 0;
      this.overlay.setThinking(false);
    }
  }

  private async askApi(reason: Reason, trigger?: Trigger) {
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
      meetingTitle: this.platform.title(),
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

  private show(s: Suggestion, reason: Reason | "session") {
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

const platform = detectPlatform();
let session: Session | null = null;

async function poll() {
  if (!platform) return;
  const live = platform.inCall();
  if (live && !session) session = new Session(platform, await loadSettings());
  if (!live && session) { session.destroy(); session = null; }
}
if (platform) {
  setInterval(poll, 2000);
  poll();
}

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
