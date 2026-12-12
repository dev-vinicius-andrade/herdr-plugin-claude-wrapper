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
});

test("acceptRecommended off: unanswerable decision is skipped", () => {
  const r = resolve(decision, cfg({ acceptRecommended: false }), NO_RULES);
  assert.equal(r.action, "skip");
});

test("acceptRecommended on: accepts the marked option", () => {
  const r = resolve(decision, cfg({ acceptRecommended: true }), NO_RULES);
  assert.equal(r.action, "allow");
  assert.equal(r.optionNum, 2);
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
