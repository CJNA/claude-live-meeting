// How to find a call and its captions on each meeting site. Class names on
// both sites are obfuscated or change often, so prefer ARIA labels and fall
// back to reading blocks by shape. English UI only.

export interface Block { el: HTMLElement; speaker: string; text: string }

export interface Platform {
  id: "meet" | "zoom";
  label: string;
  inCall(): boolean;
  captionRoot(): HTMLElement | null;
  readBlocks(root: HTMLElement): Block[];
  /** Click the site's captions button. Returns false if we didn't (or shouldn't). */
  turnOnCaptions(): boolean;
  captionsOffHint: string;
  hideCaptionsCss: string;
  meetingId(): string;
  title(): string;
}

const lineCount = (el: Element) => (el as HTMLElement).innerText.split("\n").filter((l) => l.trim()).length;

/**
 * A caption block is the smallest element whose text is "Speaker\nwords…".
 * Finding it by shape instead of class keeps us working across redesigns.
 */
export function blocksByShape(root: HTMLElement): Block[] {
  const out: Block[] = [];
  const walk = (el: HTMLElement) => {
    if (lineCount(el) < 2) return;
    const hits = [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement && lineCount(c) >= 2);
    if (hits.length) return hits.forEach(walk);
    const [speaker, ...rest] = el.innerText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (speaker.length <= 60) out.push({ el, speaker, text: rest.join(" ") });
  };
  [...root.children].forEach((c) => c instanceof HTMLElement && walk(c));
  return out;
}

export const meet: Platform = {
  id: "meet",
  label: "Google Meet",
  inCall: () => !!document.querySelector('[aria-label*="leave call" i]'),
  captionRoot: () => document.querySelector<HTMLElement>('[role="region"][aria-label*="caption" i]'),
  readBlocks: blocksByShape,
  turnOnCaptions() {
    const btn = document.querySelector<HTMLElement>('button[aria-label*="turn on captions" i]');
    btn?.click();
    return !!btn;
  },
  captionsOffHint: "Captions are off. Press C in Meet to turn them on.",
  hideCaptionsCss: `[role="region"][aria-label*="aption" i]{opacity:0!important;pointer-events:none!important}`,
  meetingId: () => `meet:${location.pathname.split("/")[1] ?? ""}`,
  title: () => document.title.replace(/^Meet\s*[-–]\s*/i, "").trim(),
};

// Zoom web client (app.zoom.us/wc/…). The desktop app is out of reach for a
// browser extension; join from the browser to use this.
const ZOOM_TRANSCRIPT = '[class*="full-transcript" i]';
const ZOOM_SUBTITLE = '[class*="live-transcription-subtitle" i], [class*="closed-caption" i]';

export const zoom: Platform = {
  id: "zoom",
  label: "Zoom",
  inCall: () =>
    !!document.querySelector('[class*="footer__leave" i], button[aria-label="Leave" i], button[aria-label*="leave meeting" i]'),
  // The full-transcript side panel names every speaker, so prefer it over the subtitle strip.
  captionRoot: () =>
    document.querySelector<HTMLElement>(ZOOM_TRANSCRIPT) ?? document.querySelector<HTMLElement>(ZOOM_SUBTITLE),
  readBlocks(root) {
    const items = [...root.querySelectorAll<HTMLElement>('[class*="transcript__item" i], [class*="subtitle__item" i]')];
    const out: Block[] = [];
    for (const el of items) {
      const name = el.querySelector<HTMLElement>('[class*="display-name" i], [class*="username" i]')?.innerText.trim();
      const msg = el.querySelector<HTMLElement>('[class*="message" i], [class*="content" i]')?.innerText.trim();
      if (name && msg) out.push({ el, speaker: name, text: msg });
    }
    if (out.length) return out;
    const shaped = blocksByShape(root);
    if (shaped.length) return shaped;
    // Subtitle strip with no names: still worth reading.
    const text = root.innerText.trim();
    return text ? [{ el: root, speaker: "Speaker", text: text.replace(/\s*\n\s*/g, " ") }] : [];
  },
  turnOnCaptions: () => false, // Zoom's CC button opens a menu; leave it to the user.
  captionsOffHint: "Turn on captions in Zoom (CC), then open View Full Transcript.",
  hideCaptionsCss: `${ZOOM_SUBTITLE}{opacity:0!important;pointer-events:none!important}`,
  meetingId: () => `zoom:${location.pathname.match(/\/wc\/(\d+)/)?.[1] ?? location.pathname}`,
  title: () => document.title.replace(/\s*[-|]\s*Zoom.*$/i, "").trim() || "Zoom meeting",
};

export function detectPlatform(): Platform | null {
  // Only reachable from the local test harness; the manifest never injects on localhost.
  if (location.hostname === "localhost") return new URLSearchParams(location.search).get("platform") === "zoom" ? zoom : meet;
  if (location.hostname === "meet.google.com") return meet;
  if (location.hostname === "zoom.us" || location.hostname.endsWith(".zoom.us")) return zoom;
  return null;
}
