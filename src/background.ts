import Anthropic from "@anthropic-ai/sdk";
import {
  loadSettings,
  type AnalyzeRequest, type AnalyzeResponse, type NotifyRequest, type Settings, type Suggestion, type SyncRequest, type SyncResponse,
} from "./lib/types";

// The Meeting Copilot bridge a Claude Code session runs (skill/mc).
const BRIDGE = "http://127.0.0.1:47321";

async function syncBridge(body: unknown): Promise<SyncResponse> {
  try {
    const res = await fetch(`${BRIDGE}/sync`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-meet-copilot": "1" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { ok: false };
    return { ok: true, ...(await res.json()) };
  } catch {
    return { ok: false }; // bridge not running: no session attached
  }
}

const SUGGESTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["respond_now", "headline", "suggested_reply", "talking_points", "coaching"],
  properties: {
    respond_now: { type: "boolean" },
    headline: { type: "string" },
    suggested_reply: { type: "string" },
    talking_points: { type: "array", items: { type: "string" } },
    coaching: { type: "string" },
  },
};

function systemPrompt(s: Settings): string {
  const who = s.names.length ? s.names.join(" / ") : "the user";
  return `You are a silent copilot for ${who} during a live Google Meet call. Nobody else in the meeting can see you. You read the live captions and help ${who} respond well.

In the transcript, lines from "You" are ${who}. Captions are machine-made: expect wrong words and missing punctuation, and read for meaning.

Decide one thing first: does ${who} need to say something right now? Set respond_now to true only when someone has just asked ${who} a question, asked for their view, or handed them the floor, and ${who} hasn't answered yet. A question to someone else, or one ${who} already answered, is false.

Then fill the card:
- headline: under 12 words. When respond_now is true, say who asked what ("Priya wants your ETA on the migration"). Otherwise, the one thing worth knowing right now.
- suggested_reply: when respond_now is true, 1-3 sentences ${who} can say aloud as written, in first person, plain and confident. Don't invent facts, numbers or commitments; where one is needed, say it plainly ("I'll confirm the date after this call"). When respond_now is false, leave it empty unless there's a clear opening worth taking.
- talking_points: up to 3 short points that would help, drawn from the meeting context and the transcript. Empty is fine.
- coaching: one short sentence of feedback on how ${who} is doing (talking too long, a missed question, an open action item, an unclear decision), or empty if nothing useful to say.

Be brief. ${who} reads this while listening to people talk.${s.context.trim() ? `\n\nWhat ${who} told you about themselves and this meeting:\n${s.context.trim()}` : ""}`;
}

function userPrompt(req: AnalyzeRequest): string {
  const why = {
    mention: `${req.trigger?.speaker} just mentioned the user by name.`,
    question: `${req.trigger?.speaker} just asked a question.`,
    periodic: "Routine check-in; nobody triggered this.",
    manual: "The user pressed the hotkey and wants help right now. Give your best suggestion even if nobody asked them anything.",
  }[req.reason];
  return `Meeting: ${req.meetingTitle || "Untitled"}
Why you're being asked: ${why}

<transcript>
${req.transcript || "(no captions yet)"}
</transcript>`;
}

async function analyze(req: AnalyzeRequest): Promise<AnalyzeResponse> {
  const s = await loadSettings();
  if (!s.apiKey) return { ok: false, error: "Add your Anthropic API key in the extension options." };

  // The key lives in this browser profile's extension storage and is only
  // ever sent to api.anthropic.com.
  const client = new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 30_000 });
  // Server-side fallback re-runs a declined request on another model. Haiku has none.
  const fallback = !s.model.startsWith("claude-haiku");

  try {
    const res = await client.beta.messages.create({
      model: s.model,
      max_tokens: 4000,
      // Live meeting: speed matters more than depth.
      output_config: { effort: "low", format: { type: "json_schema", schema: SUGGESTION_SCHEMA } },
      cache_control: { type: "ephemeral" },
      system: systemPrompt(s),
      messages: [{ role: "user", content: userPrompt(req) }],
      ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    });

    if (res.stop_reason === "refusal") return { ok: false, error: "Claude declined to answer this one." };
    if (res.stop_reason === "max_tokens") return { ok: false, error: "Claude's answer was cut off." };
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return { ok: true, suggestion: JSON.parse(text) as Suggestion };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, error: "API key was rejected. Check it in options." };
    if (e instanceof Anthropic.RateLimitError) return { ok: false, error: "Rate limited by the API. Try again shortly." };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, error: "Couldn't reach the Claude API." };
    if (e instanceof Anthropic.APIError) return { ok: false, error: `API error ${e.status}: ${e.message}` };
    if (e instanceof SyntaxError) return { ok: false, error: "Claude's answer wasn't valid JSON." };
    throw e;
  }
}

chrome.runtime.onMessage.addListener((msg: AnalyzeRequest | SyncRequest | NotifyRequest, sender, sendResponse) => {
  if (msg.type === "sync") {
    syncBridge(msg.body).then(sendResponse);
    return true;
  }
  if (msg.type === "analyze") {
    analyze(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true; // async response
  }
  if (msg.type === "notify") {
    chrome.notifications.create(`meet-${Date.now()}`, {
      type: "basic",
      iconUrl: "icon.png",
      title: msg.title,
      message: msg.message,
      priority: 2,
      requireInteraction: false,
    });
    // Bring the Meet tab forward when the notification is clicked.
    if (sender.tab?.id != null) lastMeetTab = { tabId: sender.tab.id, windowId: sender.tab.windowId };
  }
  return false;
});

let lastMeetTab: { tabId: number; windowId: number } | null = null;
chrome.notifications.onClicked.addListener((id) => {
  if (!lastMeetTab) return;
  chrome.tabs.update(lastMeetTab.tabId, { active: true });
  chrome.windows.update(lastMeetTab.windowId, { focused: true });
  chrome.notifications.clear(id);
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ url: "https://meet.google.com/*", active: true, lastFocusedWindow: true });
  const target = tab ?? (await chrome.tabs.query({ url: "https://meet.google.com/*" }))[0];
  if (target?.id != null) chrome.tabs.sendMessage(target.id, { type: "command", command });
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
