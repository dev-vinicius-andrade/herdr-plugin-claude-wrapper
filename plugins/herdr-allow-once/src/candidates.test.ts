import { test } from "node:test";
import assert from "node:assert/strict";
import { candidatesFor } from "./candidates.js";

test("no tool -> no candidates", () => {
  const { candidates } = candidatesFor("", "whatever");
  assert.equal(candidates.length, 0);
});

test("bash command: exact, subcommand family, program family, tool-wide", () => {
  const { candidates, suggested } = candidatesFor("Bash", "git push origin main");
  const rules = candidates.map((c) => c.rule);
  assert.deepEqual(rules, ["Bash(git push origin main)", "Bash(git push *)", "Bash(git *)", "Bash"]);
  // suggested is the first broadened option.
  assert.equal(candidates[suggested]!.rule, "Bash(git push *)");
});

test("bash with a flag second token skips the subcommand family", () => {
  const rules = candidatesFor("Bash", "ls -la").candidates.map((c) => c.rule);
  assert.deepEqual(rules, ["Bash(ls -la)", "Bash(ls *)", "Bash"]);
});

test("single-token bash command", () => {
  const rules = candidatesFor("Bash", "make").candidates.map((c) => c.rule);
  assert.deepEqual(rules, ["Bash(make)", "Bash(make *)", "Bash"]);
});

test("edit by extension, directory, and tool-wide", () => {
  const rules = candidatesFor("Edit", "src/app/main.ts").candidates.map((c) => c.rule);
  assert.deepEqual(rules, ["Edit(src/app/main.ts)", "Edit(*.ts)", "Edit(src/app/*)", "Edit"]);
});

test("edit of a bare filename (no dir) omits the directory candidate", () => {
  const rules = candidatesFor("Edit", "README.md").candidates.map((c) => c.rule);
  assert.deepEqual(rules, ["Edit(README.md)", "Edit(*.md)", "Edit"]);
});

test("windows backslash path", () => {
  const rules = candidatesFor("Write", "C:\\tmp\\out.log").candidates.map((c) => c.rule);
  assert.ok(rules.includes("Write(*.log)"));
  assert.ok(rules.includes("Write(C:\\tmp\\*)"));
});

test("candidates are de-duplicated", () => {
  const rules = candidatesFor("Bash", "make").candidates.map((c) => c.rule);
  assert.equal(new Set(rules).size, rules.length);
});
