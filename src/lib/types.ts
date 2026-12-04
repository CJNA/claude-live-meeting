export interface Settings {
  apiKey: string;
  model: string;
  /** Names people call you by. A mention pings you right away. */
  names: string[];
  /** Who you are, the meeting's goal, anything Claude should know. */
  context: string;
  /** Seconds between unprompted coaching checks. 0 turns them off. */
  coachEverySec: number;
  sound: boolean;
  autoCaptions: boolean;
  hideMeetCaptions: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  model: "claude-opus-5-5",
  names: [],
  context: "",
  coachEverySec: 90,
  sound: true,
  autoCaptions: true,
  hideMeetCaptions: false,
};

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  return { ...DEFAULT_SETTINGS, ...stored };
}

export type Reason = "mention" | "question" | "periodic" | "manual";

export interface Suggestion {
  /** True when the user should say something now. */
  respond_now: boolean;
  /** One line shown in the card's header. */
  headline: string;
  /** What to say, in the user's voice, ready to read aloud. Empty if nothing to say. */
  suggested_reply: string;
  /** Short facts or points to make. */
  talking_points: string[];
  /** Quiet coaching about how the meeting is going. Empty if nothing useful. */
  coaching: string;
}

export interface AnalyzeRequest {
  type: "analyze";
  reason: Reason;
  trigger?: { speaker: string; text: string };
  transcript: string;
  meetingTitle: string;
}

export type AnalyzeResponse =
  | { ok: true; suggestion: Suggestion }
  | { ok: false; error: string };

export type SyncResponse =
  | { ok: true; attached: boolean; cursor: number; lines: number; suggestions: (Suggestion & { seq: number })[] }
  | { ok: false };

export interface SyncRequest {
  type: "sync";
  body: unknown;
}

export interface NotifyRequest {
  type: "notify";
  title: string;
  message: string;
}
