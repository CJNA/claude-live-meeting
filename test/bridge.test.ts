import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";

const port = 47000 + Math.floor(Math.random() * 900);
const home = mkdtempSync(join(tmpdir(), "mc-test-"));
process.env.MC_PORT = String(port);
process.env.MC_HOME = home;
const { createServer } = await import("../skill/mc/bin/bridge.mjs");

const base = `http://127.0.0.1:${port}`;
const H = { "x-meet-copilot": "1", "content-type": "application/json" };
const post = (path: string, body: unknown, headers: Record<string, string> = H) =>
  fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
const get = (path: string) => fetch(base + path, { headers: H }).then((r) => r.json());

let server: Server;
before(() => new Promise<void>((r) => { server = createServer().listen(port, "127.0.0.1", () => r()); }));
after(() => new Promise<void>((r) => server.close(() => r())));

const meeting = { id: "meet:abc-defg-hij", platform: "Google Meet", title: "Payments sync" };

test("rejects requests without the header or from a web page", async () => {
  assert.equal((await fetch(`${base}/health`)).status, 403);
  const fromPage = await post("/sync", {}, { ...H, origin: "https://evil.example" });
  assert.equal(fromPage.status, 403);
  const fromExt = await post("/sync", {}, { ...H, origin: "chrome-extension://abc" });
  assert.equal(fromExt.status, 200);
});

test("captions and triggers flow to the watcher; replies flow back to the extension", async () => {
  const { cursor: start } = await get("/events?after=0&wait=0");

  // The watcher is long-polling when the trigger arrives.
  const watching = get(`/events?after=${start}&wait=5`);
  await new Promise((r) => setTimeout(r, 50));
  const first = await (await post("/sync", {
    meeting,
    utterances: [
      { id: 1, speaker: "Sam", text: "backfill is eighty percent done", ts: 1 },
      { id: 2, speaker: "Priya", text: "CJ, what's the ETA?", ts: 2 },
    ],
    triggers: [{ kind: "mention", speaker: "Priya", text: "CJ, what's the ETA?" }],
    after: 0,
  })).json();
  assert.equal(first.attached, true);

  const { events } = await watching;
  assert.deepEqual(events.map((e: any) => e.type), ["meeting_started", "trigger"]);
  assert.match(events[1].context, /Sam: backfill is eighty percent done\nPriya: CJ, what's the ETA\?/);

  const sent = await (await post("/suggest", { respond_now: true, headline: "ETA", suggested_reply: "Friday." })).json();
  assert.equal(sent.ok, true);
  const next = await (await post("/sync", { meeting, after: first.cursor })).json();
  assert.equal(next.suggestions.length, 1);
  assert.equal(next.suggestions[0].suggested_reply, "Friday.");
  const again = await (await post("/sync", { meeting, after: next.cursor })).json();
  assert.equal(again.suggestions.length, 0);
});

test("leaving the call ends the meeting and saves the transcript", async () => {
  const { cursor } = await get("/events?after=0&wait=0");
  await post("/sync", { meeting, ended: true, after: 0 });
  const { events } = await get(`/events?after=${cursor}&wait=0`);
  assert.equal(events[0].type, "meeting_ended");
  const files = readdirSync(join(home, "transcripts"));
  assert.equal(files.length, 1);
  assert.match(readFileSync(join(home, "transcripts", files[0]), "utf8"), /Priya: CJ, what's the ETA\?/);
});
