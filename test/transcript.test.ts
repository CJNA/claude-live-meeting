import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeCaption, detectTrigger, Transcript } from "../src/lib/transcript.ts";

test("growing caption replaces the old snapshot", () => {
  assert.equal(mergeCaption("so the plan", "so the plan is to ship"), "so the plan is to ship");
});

test("revised words take the new snapshot", () => {
  assert.equal(mergeCaption("we should ship on friday", "We should ship on Friday."), "We should ship on Friday.");
});

test("front-trimmed caption keeps the dropped start", () => {
  const prev = "okay so first we migrate the users table then we backfill the ledger";
  const next = "then we backfill the ledger and flip the flag";
  assert.equal(
    mergeCaption(prev, next),
    "okay so first we migrate the users table then we backfill the ledger and flip the flag",
  );
});

test("trim anchor ignores case and punctuation", () => {
  const prev = "Right. So the budget is fine, Then we hire two people";
  const next = "then we hire two people next quarter.";
  assert.equal(mergeCaption(prev, next), "Right. So the budget is fine, then we hire two people next quarter.");
});

test("transcript upserts by block and renders speaker lines", () => {
  const t = new Transcript();
  const a = {}, b = {};
  t.upsert(a, "Priya", "hi everyone", 1);
  t.upsert(a, "Priya", "hi everyone let's start", 2);
  t.upsert(b, "You", "sounds good", 3);
  assert.equal(t.size, 2);
  assert.equal(t.render(), "Priya: hi everyone let's start\nYou: sounds good");
  assert.equal(t.lastUpdate, 3);
});

test("render keeps only the most recent lines past the word cap", () => {
  const t = new Transcript();
  t.upsert({}, "A", "one two three");
  t.upsert({}, "B", "four five six");
  assert.equal(t.render(3), "B: four five six");
});

test("name mention triggers, case-insensitive, whole word only", () => {
  assert.equal(detectTrigger({ speaker: "Priya", text: "cj can you take that" }, ["CJ"])?.kind, "mention");
  assert.equal(detectTrigger({ speaker: "Priya", text: "we need a cjk font" }, ["CJ"]), null);
});

test("directed question triggers", () => {
  assert.equal(detectTrigger({ speaker: "Sam", text: "what do you think about the timeline" }, [])?.kind, "question");
  assert.equal(detectTrigger({ speaker: "Sam", text: "Is the deploy done?" }, [])?.kind, "question");
});

test("statements and the user's own lines don't trigger", () => {
  assert.equal(detectTrigger({ speaker: "Sam", text: "the deploy is done" }, ["CJ"]), null);
  assert.equal(detectTrigger({ speaker: "You", text: "CJ here, any questions?" }, ["CJ"]), null);
});

test("Zoom shows your own name: it counts as you", () => {
  assert.equal(detectTrigger({ speaker: "CJ Na", text: "any questions?" }, ["CJ Na", "CJ"]), null);
  assert.equal(detectTrigger({ speaker: "CJ (Me)", text: "any questions?" }, ["CJ"]), null);
});
