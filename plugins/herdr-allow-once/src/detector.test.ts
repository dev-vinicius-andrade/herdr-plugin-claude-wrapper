import { test } from "node:test";
import assert from "node:assert/strict";
import { PromptDetector, stripAnsi } from "./detector.js";

test("stripAnsi removes escape codes", () => {
  assert.equal(stripAnsi("\u001b[2mhi\u001b[0m"), "hi");
});

// Real capture shape: options collapse onto one line (cursor-positioned render),
// and the command sits between box-drawing dash runs, below a description line.
const DASH = "╌".repeat(20);
const RULE = "─".repeat(20);
const REAL_COLLAPSED =
  `${RULE}PowerShell commandList files with sudo\r\n` +
  `${DASH}sudo Get-ChildItem -Force\r\n` +
  `${DASH}Do you want to proceed?> 1. Yes      ` +
  `2. Yes, and don't ask again for: sudo Get-ChildItem -Force 3. No      ` +
  `tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`;

test("detects collapsed PowerShell prompt, extracts real command", () => {
  const d = new PromptDetector();
  const p = d.feed(REAL_COLLAPSED);
  assert.ok(p, "prompt detected");
  assert.equal(p!.kind, "tool");
  assert.equal(p!.event?.tool, "PowerShell");
  assert.equal(p!.event?.argument, "sudo Get-ChildItem -Force");
  assert.equal(p!.allowOnceNum, 1);
  assert.equal(p!.denyNum, 3);
});

test("allow-once skips the 'don't ask again' Yes", () => {
  const d = new PromptDetector();
  const p = d.feed(REAL_COLLAPSED)!;
  const once = p.options.find((o) => o.num === p.allowOnceNum);
  assert.ok(!/ask again/i.test(once!.text));
});

const BASH_LINES =
  `Bash command\r\n${DASH}npm install\r\n${DASH}` +
  `Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, and don't ask again for npm commands\r\n  3. No, and tell Claude what to do (esc)`;

test("detects line-separated Bash prompt", () => {
  const d = new PromptDetector();
  const p = d.feed(BASH_LINES);
  assert.ok(p);
  assert.equal(p!.event?.tool, "Bash");
  assert.equal(p!.event?.argument, "npm install");
  assert.equal(p!.allowOnceNum, 1);
  assert.equal(p!.denyNum, 3);
});

const EDIT = `Edit file src/app.ts\r\nDo you want to make this edit?> 1. Yes   2. Yes, allow all edits   3. No`;

test("detects an edit prompt", () => {
  const d = new PromptDetector();
  const p = d.feed(EDIT);
  assert.ok(p);
  assert.equal(p!.kind, "edit");
  assert.equal(p!.event?.argument, "src/app.ts");
  assert.equal(p!.allowOnceNum, 1);
});

test("no false positive on ordinary output", () => {
  const d = new PromptDetector();
  assert.equal(d.feed("just some logs\n1. not a prompt\n"), null);
});

test("signature stable across repeated feeds", () => {
  const d = new PromptDetector();
  const a = d.feed(REAL_COLLAPSED);
  const b = d.feed("");
  assert.equal(a!.signature, b!.signature);
});

test("recommendedNum = caret-marked default on a Yes/No prompt", () => {
  const p = new PromptDetector().feed(BASH_LINES)!;
  assert.equal(p.recommendedNum, 1); // ❯ sits on "1. Yes"
});

test("recommendedNum from collapsed '> N.' caret", () => {
  const p = new PromptDetector().feed(REAL_COLLAPSED)!;
  assert.equal(p.recommendedNum, 1); // "?> 1. Yes"
});

// A multi-choice decision prompt that is NOT Yes/No; the TUI pre-selects one.
const DECISION =
  `How should the conflict be resolved?\r\n` +
  `  1. Keep mine\r\n❯ 2. Keep theirs\r\n  3. Merge both`;

test("detects a caret selector with no Yes/No; marks recommended", () => {
  const p = new PromptDetector().feed(DECISION);
  assert.ok(p, "selector detected");
  assert.equal(p!.kind, "other");
  assert.equal(p!.event, null);
  assert.equal(p!.allowOnceNum, null);
  assert.equal(p!.denyNum, null);
  assert.equal(p!.recommendedNum, 2);
});

test("recommendedNum from literal (recommended) tag", () => {
  const p = new PromptDetector().feed(
    `Do you want to proceed?\r\n  1. No\r\n  2. Yes (recommended)`,
  )!;
  assert.equal(p.recommendedNum, 2);
});

test("no recommended marker -> recommendedNum null", () => {
  const p = new PromptDetector().feed(
    `Do you want to proceed?  1. Yes   2. Yes, allow all   3. No`,
  )!;
  assert.equal(p.recommendedNum, null);
});
