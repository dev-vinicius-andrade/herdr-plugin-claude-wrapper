import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addRule, removeRule, ownRules, setFlag, loadRaw } from "./configwrite.js";

function tmpConfig(): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "hao-cfg-"));
  return { path: join(dir, "config.json"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("addRule creates the file and adds to the chosen list", () => {
  const { path, cleanup } = tmpConfig();
  try {
    assert.equal(addRule(path, "allow", "Bash(git *)"), true);
    assert.deepEqual(ownRules(path).allow, ["Bash(git *)"]);
    // Starter comment is preserved.
    assert.ok("_help" in loadRaw(path));
  } finally {
    cleanup();
  }
});

test("adding the same rule to another list moves it (a rule means one thing)", () => {
  const { path, cleanup } = tmpConfig();
  try {
    addRule(path, "allow", "Edit(*.env)");
    addRule(path, "deny", "Edit(*.env)");
    const own = ownRules(path);
    assert.deepEqual(own.allow, []);
    assert.deepEqual(own.deny, ["Edit(*.env)"]);
  } finally {
    cleanup();
  }
});

test("adding a duplicate is idempotent", () => {
  const { path, cleanup } = tmpConfig();
  try {
    addRule(path, "allow", "Bash(npm *)");
    const second = addRule(path, "allow", "Bash(npm *)");
    assert.equal(second, false);
    assert.deepEqual(ownRules(path).allow, ["Bash(npm *)"]);
  } finally {
    cleanup();
  }
});

test("removeRule drops it from every list", () => {
  const { path, cleanup } = tmpConfig();
  try {
    addRule(path, "ask", "Bash(rm *)");
    assert.equal(removeRule(path, "Bash(rm *)"), 1);
    assert.deepEqual(ownRules(path).ask, []);
  } finally {
    cleanup();
  }
});

test("setFlag writes a scalar and keeps the rules", () => {
  const { path, cleanup } = tmpConfig();
  try {
    addRule(path, "allow", "Read(*.md)");
    setFlag(path, "acceptRecommended", true);
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    assert.equal(raw.acceptRecommended, true);
    assert.deepEqual(raw.allow, ["Read(*.md)"]);
  } finally {
    cleanup();
  }
});
