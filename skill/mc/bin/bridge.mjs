#!/usr/bin/env node
// Meeting Copilot bridge: a tiny local server between the browser extension
// (which reads meeting captions) and a Claude Code session (which writes
// replies). No dependencies. Listens on 127.0.0.1 only.
//
//   extension --POST /sync-->  bridge  <--GET /events (long-poll)-- `mc watch`
//   extension <--suggestions-- bridge  <--POST /suggest--------- `mc suggest`

import http from "node:http";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { homedir } from "node:os";

export const PORT = Number(process.env.MC_PORT || 47321);
export const HOME = process.env.MC_HOME || join(homedir(), ".meet-copilot");
const ATTACH_TTL_MS = 40_000; // a watcher long-polls at least this often
const EXTENSION_TTL_MS = 60_000; // no sync for this long = tab closed, meeting over
const CONTEXT_LINES = 8;

const state = {
  seq: 0,
  events: [], // {seq, type, ...} for `mc watch`
  suggestions: [], // {seq, ...Suggestion} for the extension
  meeting: null, // {id, platform, title, startedAt}
  lines: new Map(), // utterance id -> {id, speaker, text, ts}
  extensionSeenAt: 0,
  watcherSeenAt: 0,
  waiters: new Set(),
};

const attached = () => Date.now() - state.watcherSeenAt < ATTACH_TTL_MS;
const ordered = () => [...state.lines.values()].sort((a, b) => a.id - b.id);
const render = (last = Infinity) => ordered().slice(-last).map((l) => `${l.speaker}: ${l.text}`).join("\n");

function pushEvent(e) {
  state.events.push({ seq: ++state.seq, at: Date.now(), ...e });
  if (state.events.length > 500) state.events.splice(0, state.events.length - 500);
  for (const wake of state.waiters) wake();
}

function saveTranscript() {
  const m = state.meeting;
  if (!m || !state.lines.size) return;
  const day = new Date(m.startedAt).toISOString().slice(0, 10);
  const slug = `${m.platform}-${m.title}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60);
  mkdirSync(join(HOME, "transcripts"), { recursive: true });
  const file = join(HOME, "transcripts", `${day}-${slug}.txt`);
  writeFileSync(file, `${m.title} (${m.platform}) — ${new Date(m.startedAt).toLocaleString()}\n\n${render()}\n`);
  m.file = file;
}

function endMeeting(reason) {
  if (!state.meeting) return;
  saveTranscript();
  pushEvent({ type: "meeting_ended", meeting: state.meeting, reason, lines: state.lines.size });
  state.meeting = null;
}

function sync(body) {
  state.extensionSeenAt = Date.now();
  const m = body.meeting;
  if (m && state.meeting?.id !== m.id) {
    endMeeting("switched");
    state.meeting = { id: m.id, platform: m.platform, title: m.title || "Untitled", startedAt: Date.now() };
    state.lines.clear();
    pushEvent({ type: "meeting_started", meeting: state.meeting });
  }
  if (state.meeting && m?.title) state.meeting.title = m.title;
  for (const u of body.utterances ?? []) {
    if (typeof u.id !== "number" || typeof u.text !== "string") continue;
    state.lines.set(u.id, { id: u.id, speaker: String(u.speaker).slice(0, 80), text: u.text.slice(0, 4000), ts: u.ts });
  }
  for (const t of body.triggers ?? []) {
    pushEvent({
      type: "trigger",
      kind: t.kind, // mention | question | ask
      speaker: t.speaker,
      text: t.text,
      meeting: state.meeting,
      context: render(CONTEXT_LINES),
    });
  }
  if (body.ended) endMeeting("left call");
  const after = Number(body.after) || 0;
  return {
    attached: attached(),
    cursor: state.seq,
    lines: state.lines.size, // fewer than the extension has = we restarted; it resends everything
    suggestions: state.suggestions.filter((s) => s.seq > after),
  };
}

function status() {
  return {
    ok: true,
    attached: attached(),
    extension_seen_s: state.extensionSeenAt ? Math.round((Date.now() - state.extensionSeenAt) / 1000) : null,
    meeting: state.meeting,
    lines: state.lines.size,
  };
}

const json = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
};

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 2_000_000) throw new Error("body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

/**
 * Web pages must not be able to feed text into a Claude session. Only allow
 * requests that (a) target our loopback host, so DNS rebinding fails, and
 * (b) come from the extension or a local CLI, never a page origin. The custom
 * header makes any browser request non-simple, and we never answer CORS
 * preflights, so a page can't send one.
 */
function allowed(req) {
  const host = req.headers.host ?? "";
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return false;
  const origin = req.headers.origin;
  if (origin && !origin.startsWith("chrome-extension://")) return false;
  return req.headers["x-meet-copilot"] === "1";
}

export function createServer() {
  const server = http.createServer(async (req, res) => {
    if (!allowed(req)) return json(res, 403, { error: "forbidden" });
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === "GET" && url.pathname === "/health") return json(res, 200, status());

      if (req.method === "POST" && url.pathname === "/sync") return json(res, 200, sync(await readBody(req)));

      if (req.method === "GET" && url.pathname === "/events") {
        state.watcherSeenAt = Date.now();
        const after = Number(url.searchParams.get("after")) || 0;
        const waitMs = Math.min(Number(url.searchParams.get("wait") ?? 25) * 1000, 30_000);
        const pending = () => state.events.filter((e) => e.seq > after);
        // A watcher ahead of us means we restarted: answer now so it can resync.
        if (!pending().length && waitMs > 0 && after <= state.seq) {
          await new Promise((resolve) => {
            const done = () => { clearTimeout(timer); state.waiters.delete(done); resolve(); };
            const timer = setTimeout(done, waitMs);
            state.waiters.add(done);
            req.on("close", done);
          });
        }
        state.watcherSeenAt = Date.now();
        return json(res, 200, { cursor: state.seq, events: pending() });
      }

      if (req.method === "POST" && url.pathname === "/suggest") {
        const b = await readBody(req);
        const s = {
          seq: ++state.seq,
          respond_now: !!b.respond_now,
          headline: String(b.headline ?? ""),
          suggested_reply: String(b.suggested_reply ?? ""),
          talking_points: Array.isArray(b.talking_points) ? b.talking_points.map(String) : [],
          coaching: String(b.coaching ?? ""),
        };
        state.suggestions.push(s);
        if (state.suggestions.length > 50) state.suggestions.shift();
        return json(res, 200, { ok: true, seq: s.seq, delivered_to_extension: Date.now() - state.extensionSeenAt < 5000 });
      }

      if (req.method === "GET" && url.pathname === "/transcript") {
        const last = Number(url.searchParams.get("last")) || Infinity;
        return json(res, 200, { meeting: state.meeting, transcript: render(last) });
      }

      if (req.method === "POST" && url.pathname === "/shutdown") {
        endMeeting("bridge stopped");
        json(res, 200, { ok: true });
        return setTimeout(() => process.exit(0), 50);
      }
      json(res, 404, { error: "not found" });
    } catch (e) {
      json(res, 400, { error: String(e?.message ?? e) });
    }
  });

  const sweep = setInterval(() => {
    if (state.meeting && Date.now() - state.extensionSeenAt > EXTENSION_TTL_MS) endMeeting("tab closed");
    else if (state.meeting) saveTranscript();
  }, 30_000);
  server.on("close", () => clearInterval(sweep));
  return server;
}

// Run directly (not imported by tests). Resolve symlinks: the skill is usually symlinked.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  createServer().listen(PORT, "127.0.0.1", () => console.log(`meet-copilot bridge on 127.0.0.1:${PORT}`));
}
