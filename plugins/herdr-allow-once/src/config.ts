import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { readClaudeSettings, defaultSettingsPath } from "./settings.js";
import type { Decision, RuleSets } from "./rules.js";

/** Prompt kinds the detector classifies; the watcher only answers those listed. */
export type PromptKind = "tool" | "edit" | "trust" | "other";

export interface HerdrConfig {
  /** Master switch. false == watcher stays passive (observes, never answers). */
  autoApprove: boolean;
  /** Merge ~/.claude/settings.json allow/deny/ask as a baseline. */
  seedFromClaudeSettings: boolean;
  claudeSettingsPath: string | null;

  /** herdr-allow-once's own rules, Claude syntax: "Bash(npm *)". */
  allow: string[];
  deny: string[];
  ask: string[];

  /** Decision when no rule matches. "allow" == allow once. */
  defaultDecision: Decision;
  /** Which prompt kinds the watcher may auto-answer. */
  promptKinds: PromptKind[];
  /** Answer even when the prompt can't be parsed into a tool event. */
  approveUnparseable: boolean;

  /** Override the herdr API socket path (else $HERDR_SOCKET_PATH / default). */
  socketPath: string | null;
  /** Detect + log but never send keys. */
  dryRun: boolean;
  /** Append JSONL decisions here (also honours $HERDR_PLUGIN_STATE_DIR/herdr-allow-once.log). */
  logFile: string | null;

  /** Stamp a per-workspace sidebar badge so you can see at a glance it's active. */
  showIndicator: boolean;
  /** Workspace metadata token name; reference it as `$<name>` in sidebar.spaces rows. */
  indicatorToken: string;
}

export const DEFAULT_CONFIG: HerdrConfig = {
  autoApprove: true,
  seedFromClaudeSettings: true,
  claudeSettingsPath: null,
  allow: [],
  deny: [],
  ask: [],
  defaultDecision: "allow",
  promptKinds: ["tool", "edit"],
  approveUnparseable: false,
  socketPath: null,
  dryRun: false,
  logFile: null,
  showIndicator: true,
  indicatorToken: "allow_once",
};

export interface LoadedConfig {
  config: HerdrConfig;
  rules: RuleSets;
  configPath: string | null;
  seededFrom: string | null;
}

/**
 * Load config. Precedence: defaults < config file < HERDR_ALLOW_ONCE_* env.
 * Config file: explicit path, else $HERDR_PLUGIN_CONFIG_DIR/config.json if present.
 */
export function loadConfig(explicitPath?: string | null): LoadedConfig {
  let fileCfg: Partial<HerdrConfig> = {};
  let configPath: string | null = null;

  const candidate =
    explicitPath ??
    (process.env.HERDR_PLUGIN_CONFIG_DIR
      ? resolve(process.env.HERDR_PLUGIN_CONFIG_DIR, "config.json")
      : null);

  if (candidate && existsSync(candidate)) {
    fileCfg = JSON.parse(readFileSync(candidate, "utf8")) as Partial<HerdrConfig>;
    configPath = candidate;
  } else if (explicitPath) {
    throw new Error(`Config not found: ${resolve(explicitPath)}`);
  }

  const config: HerdrConfig = { ...DEFAULT_CONFIG, ...fileCfg };

  // Env overrides (handy for quick toggles without editing the file).
  if (process.env.HERDR_ALLOW_ONCE_DRYRUN === "1") config.dryRun = true;
  if (process.env.HERDR_ALLOW_ONCE_DISABLE === "1") config.autoApprove = false;
  if (process.env.HERDR_ALLOW_ONCE_NO_INDICATOR === "1") config.showIndicator = false;
  const envDefault = process.env.HERDR_ALLOW_ONCE_DEFAULT;
  if (envDefault === "allow" || envDefault === "ask" || envDefault === "deny") {
    config.defaultDecision = envDefault;
  }

  let seeded: RuleSets = { allow: [], deny: [], ask: [] };
  let seededFrom: string | null = null;
  if (config.seedFromClaudeSettings) {
    const sp = config.claudeSettingsPath ?? defaultSettingsPath();
    const s = readClaudeSettings(sp);
    seeded = { allow: s.allow, deny: s.deny, ask: s.ask };
    seededFrom = s.sourcePath;
  }

  const rules: RuleSets = {
    allow: [...config.allow, ...seeded.allow],
    deny: [...config.deny, ...seeded.deny],
    ask: [...config.ask, ...seeded.ask],
  };

  return { config, rules, configPath, seededFrom };
}
