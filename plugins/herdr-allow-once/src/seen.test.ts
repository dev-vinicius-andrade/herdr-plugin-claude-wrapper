import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordSeenPrompt, readSeenPrompts } from "./state.js";

function tmpDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "hao-seen-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("records a prompt and reads it back newest-first", () => {
  const { dir, cleanup } = tmpDir();
  try {
    recordSeenPrompt({ tool: "Bash", argument: "git status", kind: "tool", signature: "a", disposition: "allow", decision: null }, dir);
    recordSeenPrompt({ tool: "Edit", argument: "x.md", kind: "edit", signature: "b", disposition: "skip", decision: null }, dir);
    const seen = readSeenPrompts(dir);
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.tool, "Edit"); // newest first
    assert.equal(seen[1]!.count, 1);
  } finally {
    cleanup();
  }
});

test("same tool+argument bumps count and moves to front", () => {
  const { dir, cleanup } = tmpDir();
  try {
    recordSeenPrompt({ tool: "Bash", argument: "git push", kind: "tool", signature: "a", disposition: "allow", decision: null }, dir);
    recordSeenPrompt({ tool: "Edit", argument: "x.md", kind: "edit", signature: "b", disposition: "skip", decision: null }, dir);
    recordSeenPrompt({ tool: "Bash", argument: "git push", kind: "tool", signature: "a2", disposition: "deny", decision: "deny" }, dir);
    const seen = readSeenPrompts(dir);
    assert.equal(seen.length, 2);
    assert.equal(seen[0]!.tool, "Bash");
    assert.equal(seen[0]!.count, 2);
    assert.equal(seen[0]!.disposition, "deny"); // latest disposition wins
  } finally {
    cleanup();
  }
});

test("caps the list at 50, keeping the newest", () => {
  const { dir, cleanup } = tmpDir();
  try {
    for (let i = 0; i < 60; i++) {
      recordSeenPrompt({ tool: "Bash", argument: `cmd${i}`, kind: "tool", signature: `s${i}`, disposition: "allow", decision: null }, dir);
    }
    const seen = readSeenPrompts(dir);
    assert.equal(seen.length, 50);
    assert.equal(seen[0]!.argument, "cmd59");
  } finally {
    cleanup();
  }
});
