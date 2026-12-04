import type { Suggestion } from "./lib/types";

const CSS = `
:host { all: initial; }
.root {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
  z-index: 2147483647; width: 440px; max-width: calc(100vw - 32px);
  font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #f4f4f5; user-select: none;
}
.root.moved { transform: none; }
.root.hidden { display: none; }
.glass {
  background: rgba(18, 18, 22, 0.78);
  backdrop-filter: blur(20px) saturate(140%); -webkit-backdrop-filter: blur(20px) saturate(140%);
  border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 14px;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.35);
}
.bar { display: flex; align-items: center; gap: 8px; padding: 7px 8px 7px 12px; cursor: grab; }
.bar:active { cursor: grabbing; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #71717a; flex: none; }
.dot.live { background: #22c55e; box-shadow: 0 0 0 0 rgba(34, 197, 94, 0.6); animation: pulse 2s infinite; }
.dot.warn { background: #f59e0b; }
.status { flex: 1; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
button {
  all: unset; cursor: pointer; padding: 4px 9px; border-radius: 8px;
  color: #e4e4e7; background: rgba(255, 255, 255, 0.08); font-size: 12px;
}
button:hover { background: rgba(255, 255, 255, 0.16); }
button.primary { background: rgba(99, 102, 241, 0.85); color: white; }
button.primary:hover { background: rgba(99, 102, 241, 1); }
kbd { font: inherit; opacity: 0.65; margin-left: 4px; }
.card { margin-top: 8px; padding: 12px 14px 12px; user-select: text; }
.card.hidden { display: none; }
.card.ping { animation: ping 1.2s ease-out 2; border-color: rgba(129, 140, 248, 0.9); }
.head { display: flex; align-items: flex-start; gap: 8px; }
.headline { flex: 1; font-weight: 600; font-size: 14px; color: #fff; }
.tag { font-size: 11px; padding: 1px 7px; border-radius: 99px; background: rgba(129, 140, 248, 0.25); color: #c7d2fe; flex: none; }
.tag.hidden { display: none; }
.x { padding: 0 6px; background: transparent; color: #71717a; font-size: 16px; line-height: 1; }
.reply { margin-top: 8px; padding: 9px 11px; border-radius: 10px; background: rgba(255, 255, 255, 0.06); font-size: 14px; color: #fafafa; }
.reply.hidden, .points.hidden, .coach.hidden, .actions.hidden { display: none; }
.points { margin: 8px 0 0; padding-left: 18px; color: #d4d4d8; }
.points li { margin: 2px 0; }
.coach { margin-top: 8px; color: #a1a1aa; font-size: 12px; }
.coach::before { content: "Coach · "; color: #818cf8; }
.actions { margin-top: 8px; display: flex; gap: 6px; justify-content: flex-end; }
.err { color: #fca5a5; }
.shimmer { background: linear-gradient(90deg, #a1a1aa 0%, #fff 50%, #a1a1aa 100%); background-size: 200% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent; animation: shimmer 1.4s linear infinite; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(34,197,94,0.5); } 70% { box-shadow: 0 0 0 6px rgba(34,197,94,0); } 100% { box-shadow: 0 0 0 0 rgba(34,197,94,0); } }
@keyframes ping { 0% { box-shadow: 0 0 0 0 rgba(129,140,248,0.7); } 100% { box-shadow: 0 0 0 14px rgba(129,140,248,0); } }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
`;

const HTML = `
<div class="root">
  <div class="glass bar">
    <span class="dot"></span>
    <span class="status">Starting…</span>
    <button class="primary ask" title="Ask Claude now">Ask<kbd>⌘↵</kbd></button>
    <button class="hide" title="Hide (Alt+Shift+H brings it back)">—</button>
  </div>
  <div class="glass card hidden">
    <div class="head">
      <span class="headline"></span>
      <span class="tag hidden">Your turn</span>
      <button class="x" title="Dismiss (Esc)">×</button>
    </div>
    <div class="reply hidden"></div>
    <ul class="points hidden"></ul>
    <div class="coach hidden"></div>
    <div class="actions hidden"><button class="copy">Copy reply</button></div>
  </div>
</div>`;

/** Who answers: a Claude Code session via the local bridge, the Claude API, or nobody yet. */
export type Mode = "session" | "api" | "none";
const MODE_LABEL: Record<Mode, string> = { session: "Claude Code session", api: "Claude API", none: "type /mc in Claude Code" };

export interface OverlayHandlers {
  onAsk: () => void;
}

export class Overlay {
  private host = document.createElement("div");
  private $: <T extends HTMLElement = HTMLElement>(sel: string) => T;
  private mode: Mode = "none";
  private lines = 0;
  private captionsOff: string | null = null;

  constructor(private h: OverlayHandlers) {
    const shadow = this.host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `<style>${CSS}</style>${HTML}`;
    this.$ = (sel) => shadow.querySelector(sel)!;
    if (!/Mac/.test(navigator.userAgent)) this.$("kbd").textContent = "Ctrl↵";
    document.documentElement.append(this.host);

    this.$(".ask").addEventListener("click", () => h.onAsk());
    this.$(".hide").addEventListener("click", () => this.toggle());
    this.$(".x").addEventListener("click", () => this.dismiss());
    this.$(".copy").addEventListener("click", () => {
      navigator.clipboard.writeText(this.$(".reply").textContent ?? "");
      this.$(".copy").textContent = "Copied";
      setTimeout(() => (this.$(".copy").textContent = "Copy reply"), 1200);
    });
    window.addEventListener("keydown", this.onKey, true);
    this.enableDrag();
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      this.h.onAsk();
    } else if (e.key === "Escape" && !this.$(".card").classList.contains("hidden")) {
      this.dismiss();
    }
  };

  private enableDrag() {
    const root = this.$(".root");
    const bar = this.$(".bar");
    bar.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      const r = root.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      bar.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent) => {
        root.classList.add("moved");
        root.style.left = `${Math.max(0, Math.min(innerWidth - r.width, ev.clientX - dx))}px`;
        root.style.top = `${Math.max(0, Math.min(innerHeight - 40, ev.clientY - dy))}px`;
      };
      const up = () => {
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
    });
  }

  setMode(mode: Mode) {
    this.mode = mode;
    this.renderStatus();
  }

  setStatus(s: { lines: number } | { captionsOff: string }) {
    if ("lines" in s) { this.lines = s.lines; this.captionsOff = null; }
    else this.captionsOff = s.captionsOff;
    this.renderStatus();
  }

  private thinking = false;

  private renderStatus() {
    if (this.thinking) return;
    const dot = this.$(".dot");
    const el = this.$(".status");
    if (this.captionsOff) {
      dot.className = "dot warn";
      el.textContent = this.captionsOff;
      return;
    }
    dot.className = `dot ${this.mode === "none" ? "warn" : "live"}`;
    el.textContent = `Listening · ${this.lines} ${this.lines === 1 ? "line" : "lines"} · ${MODE_LABEL[this.mode]}`;
    el.title = this.mode === "none" ? "Type /mc in a Claude Code session, or add an API key in options" : "";
  }

  setThinking(on: boolean, label = "Thinking…") {
    this.thinking = on;
    const s = this.$(".status");
    s.classList.toggle("shimmer", on);
    if (on) s.textContent = label;
    else this.renderStatus();
  }

  showSuggestion(s: Suggestion) {
    const card = this.$(".card");
    card.classList.remove("hidden");
    this.$(".headline").textContent = s.headline || "Suggestion";
    this.$(".headline").classList.remove("err");
    this.$(".tag").classList.toggle("hidden", !s.respond_now);

    const reply = this.$(".reply");
    reply.textContent = s.suggested_reply;
    reply.classList.toggle("hidden", !s.suggested_reply);
    this.$(".actions").classList.toggle("hidden", !s.suggested_reply);

    const ul = this.$<HTMLUListElement>(".points");
    ul.replaceChildren(...s.talking_points.map((p) => Object.assign(document.createElement("li"), { textContent: p })));
    ul.classList.toggle("hidden", !s.talking_points.length);

    const coach = this.$(".coach");
    coach.textContent = s.coaching;
    coach.classList.toggle("hidden", !s.coaching);
    this.root().classList.remove("hidden");
  }

  /** A card with only a headline: an instant heads-up or an error. */
  showHeadline(text: string, isError = false) {
    this.$(".card").classList.remove("hidden");
    this.$(".headline").textContent = text;
    this.$(".headline").classList.toggle("err", isError);
    for (const sel of [".tag", ".reply", ".points", ".coach", ".actions"]) this.$(sel).classList.add("hidden");
    this.root().classList.remove("hidden");
  }

  showError(msg: string) { this.showHeadline(msg, true); }

  flash() {
    this.root().classList.remove("hidden");
    const card = this.$(".card");
    card.classList.remove("ping");
    void card.offsetWidth; // restart the animation
    card.classList.add("ping");
  }

  dismiss() { this.$(".card").classList.add("hidden"); }
  toggle() { this.root().classList.toggle("hidden"); }
  private root() { return this.$(".root"); }

  destroy() {
    window.removeEventListener("keydown", this.onKey, true);
    this.host.remove();
  }
}
