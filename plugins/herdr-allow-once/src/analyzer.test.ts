import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissedTracker, MISSED_MS, causeOfSkip, looksLikeUnparsedPrompt, type Unanswered } from "./analyzer.js";
import { DEFAULT_CONFIG, type HerdrConfig } from "./config.js";
import { recordMissed, readMissed, dismissMissed, clearMissed, updateMissedWait, exactRule, missedKey, type MissedPrompt } from "./missed.js";

type Recorded = Omit<MissedPrompt, "firstTs" | "lastTs" | "count">;

function harness() {
  let clock = 1000;
  const recorded: Recorded[] = [];
  const waits: Array<[string, number]> = [];
  const learned: string[] = [];
  const events: string[] = [];
  const tracker = new MissedTracker({
    now: () => clock,
    record: (p) => recorded.push(p),
    updateWait: (k, ms) => waits.push([k, ms]),
    learn: (r) => (learned.push(r), true),
    log: (o) => events.push(String(o.event)),
  });
  return { tracker, recorded, waits, learned, events, tick: (ms: number) => (clock += ms) };
}

const cfg = (over: Partial<HerdrConfig> = {}): HerdrConfig => ({ ...DEFAULT_CONFIG, ...over });
const un = (over: Partial<Unanswered> = {}): Unanswered => ({
  cause: "unmatched",
  reason: "no rule matched; left to human",
  tool: "Bash",
  argument: "git status",
  kind: "tool",
  signature: "sig-a",
  session: "s",
  pane: "p1",
  text: "line1\nDo you want to proceed?\n❯ 1. Yes\n  2. No",
  ...over,
});

test("a prompt is missed only after it has waited long enough", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg());
  h.tick(MISSED_MS - 1);
  h.tracker.unanswered("k", un(), cfg());
  assert.equal(h.recorded.length, 0);
  h.tick(1);
  h.tracker.unanswered("k", un(), cfg());
  h.tracker.unanswered("k", un(), cfg()); // further polls do not record again
  assert.equal(h.recorded.length, 1);
  const r = h.recorded[0]!;
  assert.equal(r.cause, "unmatched");
  assert.equal(r.risk, "safe");
  assert.equal(r.suggestion, "Bash(git status)");
  assert.equal(r.learned, "");
  assert.match(r.capture, /Do you want to proceed/);
  assert.deepEqual(h.events, ["missed"]);
});

test("answered or gone before the threshold: nothing recorded", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg());
  h.tick(500);
  h.tracker.cleared("k");
  assert.equal(h.recorded.length, 0);
  assert.equal(h.waits.length, 0);
});

test("final wait is written when a recorded prompt goes away", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg());
  h.tick(MISSED_MS);
  h.tracker.unanswered("k", un(), cfg());
  h.tick(9000);
  h.tracker.cleared("k");
  assert.deepEqual(h.waits, [[missedKey(un()), MISSED_MS + 9000]]);
});

test("a different prompt in the same pane starts its own clock", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg());
  h.tick(MISSED_MS - 100);
  h.tracker.unanswered("k", un({ signature: "sig-b", argument: "git log" }), cfg());
  h.tick(200);
  h.tracker.unanswered("k", un({ signature: "sig-b", argument: "git log" }), cfg());
  assert.equal(h.recorded.length, 0);
});

test("autoLearn off: suggest only, never write a rule", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg({ autoLearn: "off" }));
  assert.equal(h.learned.length, 0);
});

test("autoLearn safe: a read-only command is learned at once, as the exact command", () => {
  const h = harness();
  h.tracker.unanswered("k", un(), cfg({ autoLearn: "safe" }));
  assert.deepEqual(h.learned, ["Bash(git status)"]);
  assert.equal(h.recorded[0]!.learned, "Bash(git status)");
  assert.deepEqual(h.events, ["learned"]);
  h.tracker.unanswered("k", un(), cfg({ autoLearn: "safe" }));
  assert.equal(h.learned.length, 1); // once per prompt
});

test("autoLearn respects the level and never learns the risky or the unknown", () => {
  for (const [argument, setting] of [
    ["npm test", "safe"],
    ["rm -rf dist", "routine"],
    ["node script.mjs", "routine"],
    ["git status && git push", "routine"],
  ] as const) {
    const h = harness();
    h.tracker.unanswered("k", un({ argument }), cfg({ autoLearn: setting }));
    assert.equal(h.learned.length, 0, argument);
  }
  const h = harness();
  h.tracker.unanswered("k", un({ argument: "npm test" }), cfg({ autoLearn: "routine" }));
  assert.deepEqual(h.learned, ["Bash(npm test)"]);
});

test("autoLearn only when a missing rule is the cause", () => {
  const h = harness();
  h.tracker.unanswered("k", un({ cause: "not-live" }), cfg({ autoLearn: "routine" }));
  assert.equal(h.learned.length, 0);
  h.tick(MISSED_MS);
  h.tracker.unanswered("k", un({ cause: "not-live" }), cfg({ autoLearn: "routine" }));
  assert.equal(h.recorded[0]!.suggestion, ""); // a rule would not help
});

test("a command with a wildcard character gets no exact rule", () => {
  assert.equal(exactRule("Bash", "ls *.ts"), "");
  assert.equal(exactRule("Bash", "a\nb"), "");
  assert.equal(exactRule("", "x"), "");
  assert.equal(exactRule("Read", "/etc/hosts"), "Read(/etc/hosts)");
  const h = harness();
  h.tracker.unanswered("k", un({ argument: "ls *.ts" }), cfg({ autoLearn: "safe" }));
  assert.equal(h.learned.length, 0);
});

test("analyzer off records nothing; captureMissed off keeps no pane text", () => {
  const off = harness();
  off.tracker.unanswered("k", un(), cfg({ analyzer: false }));
  off.tick(MISSED_MS * 2);
  off.tracker.unanswered("k", un(), cfg({ analyzer: false }));
  assert.equal(off.recorded.length, 0);

  const h = harness();
  h.tracker.unanswered("k", un(), cfg({ captureMissed: false }));
  h.tick(MISSED_MS);
  h.tracker.unanswered("k", un(), cfg({ captureMissed: false }));
  assert.equal(h.recorded[0]!.capture, "");
});

test("causeOfSkip: skips the user asked for are not missed", () => {
  assert.equal(causeOfSkip("rule-ask"), null);
  assert.equal(causeOfSkip("trust"), null);
  assert.equal(causeOfSkip("disabled"), null);
  assert.equal(causeOfSkip(null), null);
  assert.equal(causeOfSkip("unmatched"), "unmatched");
  assert.equal(causeOfSkip("not-live"), "not-live");
});

test("looksLikeUnparsedPrompt: a question with numbered options under it", () => {
  assert.equal(looksLikeUnparsedPrompt("Do you want to proceed?\n  1. Keep local\n  2. Abort"), true);
  assert.equal(looksLikeUnparsedPrompt("Sure. Do you want to continue with the refactor?\nI can also do X."), false);
  assert.equal(looksLikeUnparsedPrompt("just logs\n1. not a prompt"), false);
});

// --- missed-prompts.json ---

const base: Recorded = {
  cause: "unmatched", reason: "r", tool: "Bash", argument: "git status", kind: "tool", signature: "s",
  session: "s", pane: "p", waitedMs: 3000, risk: "safe", riskWhy: "w", suggestion: "Bash(git status)",
  learned: "", capture: "cap",
};

test("recordMissed de-duplicates, counts, keeps the longest wait and a learned rule", () => {
  const dir = mkdtempSync(join(tmpdir(), "hao-missed-"));
  recordMissed(base, dir);
  recordMissed({ ...base, waitedMs: 9000, learned: "Bash(git status)", capture: "" }, dir);
  recordMissed({ ...base, argument: "git log", waitedMs: 100 }, dir);
  recordMissed({ ...base, waitedMs: 4000 }, dir);
  const list = readMissed(dir);
  assert.equal(list.length, 2);
  assert.equal(list[0]!.argument, "git status"); // newest first
  assert.equal(list[0]!.count, 3);
  assert.equal(list[0]!.waitedMs, 9000);
  assert.equal(list[0]!.learned, "Bash(git status)");
  assert.equal(list[0]!.capture, "cap");
});

test("updateMissedWait, dismissMissed, clearMissed", () => {
  const dir = mkdtempSync(join(tmpdir(), "hao-missed-"));
  recordMissed(base, dir);
  const key = missedKey(base);
  updateMissedWait(key, 12000, dir);
  updateMissedWait(key, 5, dir); // never shrinks
  assert.equal(readMissed(dir)[0]!.waitedMs, 12000);
  assert.equal(dismissMissed("nope", dir), false);
  assert.equal(dismissMissed(key, dir), true);
  assert.equal(readMissed(dir).length, 0);
  recordMissed(base, dir);
  clearMissed(dir);
  assert.equal(readMissed(dir).length, 0);
});
