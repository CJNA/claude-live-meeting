// Pure transcript logic: no DOM, no chrome.* — unit-tested in test/.

export interface Utterance {
  id: number;
  speaker: string;
  text: string;
  startedAt: number;
  updatedAt: number;
}

export type TriggerKind = "mention" | "question";

export interface Trigger {
  kind: TriggerKind;
  speaker: string;
  text: string;
}

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

/**
 * Meet rewrites a caption block as it listens: it revises recent words and,
 * once a block gets long, drops words off the front. Merge the new snapshot
 * into what we already have without losing the dropped start.
 */
export function mergeCaption(prev: string, next: string): string {
  if (!prev) return next;
  if (!next) return prev;
  if (next.startsWith(prev)) return next;

  // Front got trimmed: the first few words of `next` reappear later in `prev`.
  // Splice there so the dropped start survives. Search from the end so a
  // repeated phrase anchors on its latest occurrence.
  const a = words(prev);
  const an = a.map(norm);
  const bn = words(next).map(norm);
  const ANCHOR = 3;
  if (bn.length >= ANCHOR) {
    for (let i = an.length - ANCHOR; i > 0; i--) {
      if (an[i] === bn[0] && an[i + 1] === bn[1] && an[i + 2] === bn[2]) {
        return [...a.slice(0, i), next].join(" ");
      }
    }
  }
  // Otherwise it's a revision of the same text (punctuation, corrected words).
  return next;
}

export class Transcript {
  private items: Utterance[] = [];
  private byKey = new WeakMap<object, Utterance>();
  private nextId = 1;

  /** Upsert by caller-supplied key (one per caption block). Returns the utterance. */
  upsert(key: object, speaker: string, text: string, now = Date.now()): Utterance {
    let u = this.byKey.get(key);
    if (!u) {
      u = { id: this.nextId++, speaker, text, startedAt: now, updatedAt: now };
      this.byKey.set(key, u);
      this.items.push(u);
      return u;
    }
    const merged = mergeCaption(u.text, text);
    if (merged !== u.text) {
      u.text = merged;
      u.updatedAt = now;
    }
    return u;
  }
  all(): readonly Utterance[] { return this.items; }

  /** Recent transcript as "Speaker: text" lines, capped to roughly maxWords. */
  render(maxWords = 3000): string {
    const out: string[] = [];
    let count = 0;
    for (let i = this.items.length - 1; i >= 0 && count < maxWords; i--) {
      const u = this.items[i];
      out.push(`${u.speaker}: ${u.text}`);
      count += words(u.text).length;
    }
    return out.reverse().join("\n");
  }

  get size() { return this.items.length; }
  get lastUpdate() { return this.items.at(-1)?.updatedAt ?? 0; }
}

// Meet labels your own captions "You"; Zoom uses your display name.
const SELF = new Set(["you", "your presentation", "me"]);
export const isSelf = (speaker: string, names: string[] = []) => {
  const s = speaker.trim().toLowerCase().replace(/\s*\((me|you|host)\)\s*$/g, "");
  return SELF.has(s) || names.some((n) => n.trim() && s === n.trim().toLowerCase());
};

const DIRECT = [
  /\bwhat do you think\b/i,
  /\bany thoughts\b/i,
  /\b(can|could|would|will|do|did|have|are) you\b.*\?/i,
  /\bwhat about you\b/i,
  /\byour (take|thoughts|view|opinion|update)\b/i,
  /\bover to you\b/i,
];

/**
 * Cheap, instant local check run when a speaker pauses. A mention always
 * triggers; a question triggers only when it looks directed at someone, and
 * Claude decides whether it's actually for the user.
 */
export function detectTrigger(u: Pick<Utterance, "speaker" | "text">, names: string[]): Trigger | null {
  if (isSelf(u.speaker, names)) return null;
  const text = u.text;
  for (const name of names) {
    const n = name.trim();
    if (!n) continue;
    const re = new RegExp(`(^|[^\\p{L}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu");
    if (re.test(text)) return { kind: "mention", speaker: u.speaker, text };
  }
  const tail = text.slice(-240);
  if (DIRECT.some((re) => re.test(tail)) || /\?\s*$/.test(tail)) {
    return { kind: "question", speaker: u.speaker, text };
  }
  return null;
}
