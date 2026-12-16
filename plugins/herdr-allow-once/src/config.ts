import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
  /**
   * Rules allowed even when nothing else matches and defaultDecision is not
   * "allow" (whitelist mode). Lowest precedence: any deny / ask / allow rule,
   * yours or seeded, is consulted first. Set to [] to turn off.
   */
  defaultAllow: string[];
  /** Which prompt kinds the watcher may auto-answer. */
  promptKinds: PromptKind[];
  /** Answer even when the prompt can't be parsed into a tool event. */
  approveUnparseable: boolean;

  /**
   * Opt-in: for a prompt the Yes/No path doesn't auto-answer (e.g. a multi-choice
   * decision), accept the option the TUI marks as default/recommended. When no
   * option is marked, the watcher declines and leaves it to you. Still gated by
   * deny/ask rules where the prompt parses into a tool event. Default false.
   */
  acceptRecommended: boolean;
  /**
   * With acceptRecommended: also accept an option marked only by the selection
   * caret (`❯`), not by an explicit `(recommended)` / `(default)` label. The
   * caret is just where the cursor starts, so this answers every multi-choice
   * question with its first option. Default false.
   */
  acceptCaretDefault: boolean;
  /**
   * Only answer a prompt that is the last thing in the pane. Keeps the watcher
   * from typing into a pane that merely displays prompt-like text (a `cat` of a
   * log or README). Turn off only if real prompts are being skipped as stale.
   */
  requireLivePrompt: boolean;

  /**
   * Record prompts the watcher did not answer (and why) so the panel can show
   * them and suggest a rule. Local files only.
   */
  analyzer: boolean;
  /**
   * With the analyzer: keep the pane text of a missed prompt, for diagnosing a
   * prompt that should have been answered. It can contain code from the pane;
   * it stays in the plugin's state directory.
   */
  captureMissed: boolean;
  /**
   * Let the analyzer add an allow rule by itself for an unmatched prompt it
   * judges harmless: "off" (only suggest), "safe" (read-only commands and file
   * reads) or "routine" (also the project's build / test / lint / type-check).
   * Only ever the exact command, never a wildcard.
   */
  autoLearn: "off" | "safe" | "routine";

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
  defaultAllow: ["Read", "Edit"],
  promptKinds: ["tool", "edit"],
  approveUnparseable: false,
  acceptRecommended: false,
  acceptCaretDefault: false,
  requireLivePrompt: true,
  analyzer: true,
  captureMissed: true,
  autoLearn: "off",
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
  if (process.env.HERDR_ALLOW_ONCE_RECOMMENDED === "1") config.acceptRecommended = true;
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

/** Where loadConfig() looks for config.json, or null when herdr set no config dir. */
export function configFilePath(): string | null {
  return process.env.HERDR_PLUGIN_CONFIG_DIR
    ? resolve(process.env.HERDR_PLUGIN_CONFIG_DIR, "config.json")
    : null;
}

/** mtime of a file in ms, or 0 when it is missing/unreadable. */
export function fileMtimeMs(path: string | null): number {
  if (!path) return 0;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * Starter config.json written on first setup (and by the `edit` entrypoint when
 * none exists), so the rules are a file to edit rather than something hidden.
 * `_help` is an inert comment the loader ignores.
 */
export const STARTER_CONFIG = {
  _help: [
    'herdr-allow-once rules. Syntax: "Tool" or "Tool(glob)"; glob * = any chars.',
    "Precedence: deny > ask > allow > defaultDecision. Patterns test the command",
    "line (Bash/PowerShell) or the file path (Edit/Write/Read).",
    'Examples: "Bash(git *)", "Bash(npm *)", "Edit(*.md)", "Edit(*.env)".',
    'defaultDecision "allow" = auto-accept everything unmatched; "ask" = whitelist',
    "mode. defaultAllow: tools accepted even in whitelist mode when no rule",
    "matches (deny / ask still win); [] turns it off. An Edit rule also covers",
    "file creation (Write). Also seeded from ~/.claude/settings.json.",
    "acceptRecommended: for a",
    "multi-choice prompt that is not Yes/No, accept the option labelled",
    "(recommended) or (default); if none is labelled, it's left to you. Add",
    '"acceptCaretDefault": true to also accept the option the cursor starts on.',
    "autoLearn: \"off\" | \"safe\" | \"routine\" — let the analyzer allow, by itself,",
    "the exact command of an unmatched prompt it judges harmless (panel: [l]).",
    "Edits apply live — no restart.",
  ],
  defaultDecision: "allow",
  defaultAllow: ["Read", "Edit"],
  allow: [] as string[],
  ask: [] as string[],
  deny: [] as string[],
  acceptRecommended: false,
};

/** Write the starter config.json if the user has none. Returns the path + whether written. */
export function ensureStarterConfig(path = configFilePath()): { path: string | null; wrote: boolean } {
  if (!path || existsSync(path)) return { path, wrote: false };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(STARTER_CONFIG, null, 2) + "\n");
  return { path, wrote: true };
}
