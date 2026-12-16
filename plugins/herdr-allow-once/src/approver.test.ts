import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "./approver.js";
import { DEFAULT_CONFIG, type HerdrConfig } from "./config.js";
import type { DetectedPrompt } from "./detector.js";
import type { RuleSets } from "./rules.js";

const NO_RULES: RuleSets = { allow: [], deny: [], ask: [] };
const cfg = (over: Partial<HerdrConfig> = {}): HerdrConfig => ({ ...DEFAULT_CONFIG, ...over });

const prompt = (over: Partial<DetectedPrompt> = {}): DetectedPrompt => ({
  kind: "tool",
  event: { tool: "Bash", argument: "npm test" },
  signature: "sig",
  options: [],
  allowOnceNum: 1,
  denyNum: 3,
  recommendedNum: null,
  recommendedSource: null,
  live: true,
  ...over,
});

test("Yes/No permission prompt auto-answers allow once", () => {
  const r = resolve(prompt(), cfg(), NO_RULES);
  assert.equal(r.action, "allow");
  assert.equal(r.optionNum, 1);
});

test("deny rule wins over everything", () => {
  const r = resolve(
    prompt({ recommendedNum: 1 }),
    cfg({ acceptRecommended: true }),
    { allow: [], ask: [], deny: ["Bash(npm *)"] },
  );
  assert.equal(r.action, "deny");
  assert.equal(r.optionNum, 3);
});

test("ask rule leaves it to the human", () => {
  const r = resolve(prompt(), cfg(), { allow: [], deny: [], ask: ["Bash(npm *)"] });
  assert.equal(r.action, "skip");
});

test("folder-trust is never auto-answered", () => {
  const r = resolve(prompt({ kind: "trust", event: null, allowOnceNum: 1 }), cfg(), NO_RULES);
  assert.equal(r.action, "skip");
});

// --- recommended fallback ---

const decision = prompt({
  kind: "other",
  event: null,
  allowOnceNum: null,
  denyNum: null,
  recommendedNum: 2,
  recommendedSource: "tag",
});

test("acceptRecommended off: unanswerable decision is skipped", () => {
  const r = resolve(decision, cfg({ acceptRecommended: false }), NO_RULES);
  assert.equal(r.action, "skip");
});

test("acceptRecommended on: accepts the option labelled recommended", () => {
  const r = resolve(decision, cfg({ acceptRecommended: true }), NO_RULES);
  assert.equal(r.action, "allow");
  assert.equal(r.optionNum, 2);
});

const caretOnly = { ...decision, recommendedSource: "caret" as const };

test("acceptRecommended on: a cursor caret alone is not a recommendation", () => {
  const r = resolve(caretOnly, cfg({ acceptRecommended: true }), NO_RULES);
  assert.equal(r.action, "skip");
});

test("acceptCaretDefault opts in to the cursor-marked option", () => {
  const r = resolve(caretOnly, cfg({ acceptRecommended: true, acceptCaretDefault: true }), NO_RULES);
  assert.equal(r.action, "allow");
  assert.equal(r.optionNum, 2);
});

test("acceptRecommended never approves a Yes/No prompt the rules left to the human", () => {
  // whitelist mode, nothing matched, caret on "1. Yes".
  const r = resolve(
    prompt({ recommendedNum: 1, recommendedSource: "caret" }),
    cfg({ acceptRecommended: true, acceptCaretDefault: true, defaultDecision: "ask" }),
    NO_RULES,
  );
  assert.equal(r.action, "skip");
});

test("a prompt that is not live is never answered, even by a deny rule", () => {
  const stale = prompt({ live: false });
  assert.equal(resolve(stale, cfg(), NO_RULES).action, "skip");
  assert.equal(resolve(stale, cfg(), { allow: [], ask: [], deny: ["Bash(npm *)"] }).action, "skip");
});

test("requireLivePrompt=false restores answering regardless of position", () => {
  const r = resolve(prompt({ live: false }), cfg({ requireLivePrompt: false }), NO_RULES);
  assert.equal(r.action, "allow");
});

test("acceptRecommended on but nothing marked: skipped", () => {
  const r = resolve(
    prompt({ kind: "other", event: null, allowOnceNum: null, denyNum: null, recommendedNum: null }),
    cfg({ acceptRecommended: true }),
    NO_RULES,
  );
  assert.equal(r.action, "skip");
});

test("recommended does not override the Yes/No allow-once path", () => {
  // caret on a different option than allow-once; allow-once still wins.
  const r = resolve(prompt({ recommendedNum: 2 }), cfg({ acceptRecommended: true }), NO_RULES);
  assert.equal(r.optionNum, 1);
});

// --- defaultAllow ---

const whitelist = (over: Partial<HerdrConfig> = {}) => cfg({ defaultDecision: "ask", ...over });
const readPrompt = prompt({ event: { tool: "Read", argument: "/etc/hosts" } });
const editPrompt = prompt({ kind: "edit", event: { tool: "Edit", argument: "src/app.ts" } });
const writePrompt = prompt({ kind: "edit", event: { tool: "Write", argument: "src/new.ts" } });

test("whitelist mode: Read / Edit / Write are allowed by default", () => {
  for (const p of [readPrompt, editPrompt, writePrompt]) {
    const r = resolve(p, whitelist(), NO_RULES);
    assert.equal(r.action, "allow");
    assert.equal(r.optionNum, 1);
  }
});

test("whitelist mode: a command is still left to the human", () => {
  assert.equal(resolve(prompt(), whitelist(), NO_RULES).action, "skip");
});

test("deny / ask rules win over defaultAllow", () => {
  const ask = resolve(editPrompt, whitelist(), { allow: [], deny: [], ask: ["Edit(src/*)"] });
  assert.equal(ask.action, "skip");
  const deny = resolve(readPrompt, whitelist(), { allow: [], ask: [], deny: ["Read(/etc/*)"] });
  assert.equal(deny.action, "deny");
});

test("defaultAllow: [] turns it off; a disabled prompt kind is respected", () => {
  assert.equal(resolve(readPrompt, whitelist({ defaultAllow: [] }), NO_RULES).action, "skip");
  assert.equal(resolve(editPrompt, whitelist({ promptKinds: ["tool"] }), NO_RULES).action, "skip");
});
