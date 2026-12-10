import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RuleSets } from "./rules.js";

/**
 * Read Claude Code's settings and extract permission rule sets.
 *
 * Claude Code has used two shapes over time:
 *   - flat top-level `allow` / `deny` / `ask` arrays
 *   - nested `permissions: { allow, deny, ask, defaultMode }`
 * We read whichever is present and merge both when both exist.
 */
export interface ClaudeSettings extends RuleSets {
  defaultMode?: string;
  sourcePath: string | null;
}

const EMPTY: ClaudeSettings = {
  allow: [],
  deny: [],
  ask: [],
  sourcePath: null,
};

export function defaultSettingsPath(): string {
  return join(homedir(), ".claude", "settings.json");
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function readClaudeSettings(path = defaultSettingsPath()): ClaudeSettings {
  if (!existsSync(path)) return { ...EMPTY };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`Failed to parse Claude settings at ${path}: ${(err as Error).message}`);
  }

  const nested = (parsed.permissions ?? {}) as Record<string, unknown>;

  const merge = (key: "allow" | "deny" | "ask") => [
    ...asStringArray(parsed[key]),
    ...asStringArray(nested[key]),
  ];

  const defaultMode =
    (typeof nested.defaultMode === "string" && nested.defaultMode) ||
    (typeof parsed.defaultMode === "string" && parsed.defaultMode) ||
    undefined;

  return {
    allow: merge("allow"),
    deny: merge("deny"),
    ask: merge("ask"),
    defaultMode,
    sourcePath: path,
  };
}
