import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  spaceKey,
  isSpaceEnabled,
  setSpaceEnabled,
  isGloballyEnabled,
  setGloballyEnabled,
  readPause,
} from "./state.js";

function withDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "hao-state-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("spaces default to enabled", () => {
  withDir((dir) => {
    assert.equal(isSpaceEnabled(spaceKey("s1", "w1"), dir), true);
    assert.equal(isGloballyEnabled(dir), true);
  });
});

test("pausing one space does not affect another", () => {
  withDir((dir) => {
    setSpaceEnabled(spaceKey("s1", "w1"), false, dir);
    assert.equal(isSpaceEnabled(spaceKey("s1", "w1"), dir), false);
    assert.equal(isSpaceEnabled(spaceKey("s1", "w2"), dir), true);
    assert.equal(isSpaceEnabled(spaceKey("s2", "w1"), dir), true); // session-namespaced
  });
});

test("re-enabling a space clears its pause", () => {
  withDir((dir) => {
    const k = spaceKey("s1", "w1");
    setSpaceEnabled(k, false, dir);
    setSpaceEnabled(k, true, dir);
    assert.equal(isSpaceEnabled(k, dir), true);
    assert.deepEqual(readPause(dir).spaces, []);
  });
});

test("global pause overrides per-space enabled", () => {
  withDir((dir) => {
    setGloballyEnabled(false, dir);
    assert.equal(isSpaceEnabled(spaceKey("s1", "w1"), dir), false);
    setGloballyEnabled(true, dir);
    assert.equal(isSpaceEnabled(spaceKey("s1", "w1"), dir), true);
  });
});

test("legacy `disabled` flag is honoured as a global pause, then migrated away", () => {
  withDir((dir) => {
    writeFileSync(join(dir, "disabled"), "x");
    assert.equal(isGloballyEnabled(dir), false);
    // any write migrates: the legacy flag is removed and pause.json takes over
    setSpaceEnabled(spaceKey("s1", "w1"), false, dir);
    assert.equal(existsSync(join(dir, "disabled")), false);
  });
});
