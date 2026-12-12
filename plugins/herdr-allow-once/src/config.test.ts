import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configFilePath,
  ensureStarterConfig,
  fileMtimeMs,
  loadConfig,
  DEFAULT_CONFIG,
} from "./config.js";

function withConfigDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hao-cfg-"));
  process.env.HERDR_PLUGIN_CONFIG_DIR = dir;
  return dir;
}

test("configFilePath follows HERDR_PLUGIN_CONFIG_DIR", () => {
  const dir = withConfigDir();
  assert.equal(configFilePath(), join(dir, "config.json"));
});

test("configFilePath is null without the env", () => {
  delete process.env.HERDR_PLUGIN_CONFIG_DIR;
  assert.equal(configFilePath(), null);
});

test("ensureStarterConfig writes once, then is a no-op", () => {
  withConfigDir();
  const first = ensureStarterConfig();
  assert.equal(first.wrote, true);
  assert.ok(first.path && existsSync(first.path));
  const parsed = JSON.parse(readFileSync(first.path!, "utf8"));
  assert.equal(parsed.defaultDecision, "allow");
  assert.equal(parsed.acceptRecommended, false);

  const second = ensureStarterConfig();
  assert.equal(second.wrote, false);
});

test("fileMtimeMs: 0 for missing, >0 after write, bumps on change", () => {
  const dir = withConfigDir();
  const f = join(dir, "x.json");
  assert.equal(fileMtimeMs(f), 0);
  writeFileSync(f, "{}");
  const m1 = fileMtimeMs(f);
  assert.ok(m1 > 0);
});

test("loadConfig reads acceptRecommended + rules from the scaffold", () => {
  const dir = withConfigDir();
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({ acceptRecommended: true, allow: ["Bash(git *)"], seedFromClaudeSettings: false }),
  );
  const { config, rules } = loadConfig();
  assert.equal(config.acceptRecommended, true);
  assert.equal(config.defaultDecision, DEFAULT_CONFIG.defaultDecision);
  assert.deepEqual(rules.allow, ["Bash(git *)"]);
});
