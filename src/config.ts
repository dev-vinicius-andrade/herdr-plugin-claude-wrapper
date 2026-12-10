import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { readClaudeSettings, defaultSettingsPath } from "./settings.js";
import type { Decision, RuleSets } from "./rules.js";

export type RunMode = "pty" | "hook" | "both";
export type PromptKind = "tool" | "edit" | "trust" | "other";

export interface HerdrConfig {
  /** Master switch. When false, herdr is a transparent pass-through. */
  autoApprove: boolean;
  /** Merge ~/.claude/settings.json allow/deny/ask as a baseline. */
  seedFromClaudeSettings: boolean;
  claudeSettingsPath: string | null;
  mode: RunMode;

  /** herdr's own rules, layered on top of the seeded ones. */
  allow: string[];
  deny: string[];
  ask: string[];

  /** Decision when no rule matches an event. "allow" == "allow once". */
  defaultDecision: Decision;
  /** Which prompt kinds herdr is permitted to auto-answer. */
  promptKinds: PromptKind[];
  /** When a prompt can't be parsed into a tool event, apply defaultDecision anyway. */
  approveUnparseable: boolean;

  /** Extra regexes (strings) that also mark the tail buffer as a permission prompt. */
  promptPatterns: string[];

  logFile: string | null;
  dryRun: boolean;
  /** Log the raw plain-text prompt tail whenever a question appears, even if unparsed. */
  debug: boolean;
  /** Dump ALL raw PTY output (ANSI included) to this file, for diagnosis. */
  tracePath: string | null;
}

export const DEFAULT_CONFIG: HerdrConfig = {
  autoApprove: true,
  seedFromClaudeSettings: true,
  claudeSettingsPath: null,
  mode: "pty",
  allow: [],
  deny: [],
  ask: [],
  defaultDecision: "allow",
  promptKinds: ["tool", "edit"],
  approveUnparseable: false,
  promptPatterns: [],
  logFile: null,
  dryRun: false,
  debug: false,
  tracePath: null,
};

export interface LoadedConfig {
  config: HerdrConfig;
  /** herdr rules merged with seeded Claude rules (deny/ask/allow). */
  rules: RuleSets;
  configPath: string | null;
  seededFrom: string | null;
}

export function loadConfig(path: string | null): LoadedConfig {
  let fileCfg: Partial<HerdrConfig> = {};
  let configPath: string | null = null;

  if (path) {
    const resolved = resolve(path);
    if (!existsSync(resolved)) {
      throw new Error(`Config not found: ${resolved}`);
    }
    fileCfg = JSON.parse(readFileSync(resolved, "utf8")) as Partial<HerdrConfig>;
    configPath = resolved;
  }

  const config: HerdrConfig = { ...DEFAULT_CONFIG, ...fileCfg };

  let seeded: RuleSets = { allow: [], deny: [], ask: [] };
  let seededFrom: string | null = null;
  if (config.seedFromClaudeSettings) {
    const settingsPath = config.claudeSettingsPath ?? defaultSettingsPath();
    const s = readClaudeSettings(settingsPath);
    seeded = { allow: s.allow, deny: s.deny, ask: s.ask };
    seededFrom = s.sourcePath;
  }

  // herdr's own rules take precedence by being listed first (deny/ask still win
  // globally via evaluate()'s precedence, regardless of order).
  const rules: RuleSets = {
    allow: [...config.allow, ...seeded.allow],
    deny: [...config.deny, ...seeded.deny],
    ask: [...config.ask, ...seeded.ask],
  };

  return { config, rules, configPath, seededFrom };
}
