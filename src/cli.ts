#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, DEFAULT_CONFIG, type HerdrConfig } from "./config.js";
import { run } from "./runner.js";
import { writeHook } from "./hook.js";
import { readClaudeSettings, defaultSettingsPath } from "./settings.js";

interface Args {
  cmd: string;
  flags: Map<string, string | boolean>;
  rest: string[]; // after `--`
}

function parse(argv: string[]): Args {
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  let rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags.set(key, next);
        i++;
      } else {
        flags.set(key, true);
      }
    } else if (a.startsWith("-") && a.length > 1) {
      const key = a.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        flags.set(key, next);
        i++;
      } else {
        flags.set(key, true);
      }
    } else {
      positionals.push(a);
    }
  }
  return { cmd: positionals[0] ?? "run", flags, rest };
}

function flagStr(f: Map<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const v = f.get(k);
    if (typeof v === "string") return v;
  }
  return undefined;
}
function flagBool(f: Map<string, string | boolean>, ...keys: string[]): boolean {
  return keys.some((k) => f.get(k) === true || f.get(k) === "true");
}

const HELP = `herdr - herd Claude Code terminals: auto-answer permission prompts.

Usage:
  herdr [run] [options] [-- <claude args>]   Wrap 'claude' and auto-answer prompts
  herdr init [--out herdr.config.json]        Write a default config file
  herdr hook [--out herdr-hook.js]            Generate a PreToolUse hook + snippet
  herdr settings                              Show seeded rules from Claude settings
  herdr help

Options (run):
  -c, --config <path>    Config file (default: ./herdr.config.json if present)
  --cmd <command>        Command to wrap (default: claude)
  --default <d>          Decision for unmatched prompts: allow|ask|deny
  --dry-run              Detect and log, but do not send keystrokes
  --no-approve           Pass through transparently (autoApprove=false)
  --debug                Log raw prompt tail on any question (for tuning)
  --trace <file>         Dump ALL raw claude output to this file (diagnosis)
  --log <file>           Append JSONL decisions to this file
`;

function resolveConfigPath(explicit?: string): string | null {
  if (explicit) return explicit;
  const local = resolve(process.cwd(), "herdr.config.json");
  return existsSync(local) ? local : null;
}

function applyOverrides(cfg: HerdrConfig, f: Args["flags"]): HerdrConfig {
  const out = { ...cfg };
  if (flagBool(f, "dry-run")) out.dryRun = true;
  if (flagBool(f, "debug")) out.debug = true;
  const trace = flagStr(f, "trace");
  if (trace) out.tracePath = resolve(trace);
  if (flagBool(f, "no-approve")) out.autoApprove = false;
  const def = flagStr(f, "default");
  if (def === "allow" || def === "ask" || def === "deny") out.defaultDecision = def;
  const log = flagStr(f, "log");
  if (log) out.logFile = resolve(log);
  return out;
}

async function main() {
  const args = parse(process.argv.slice(2));

  if (args.cmd === "help" || flagBool(args.flags, "help", "h")) {
    process.stdout.write(HELP);
    return;
  }

  if (args.cmd === "init") {
    const out = resolve(flagStr(args.flags, "out", "o") ?? "herdr.config.json");
    if (existsSync(out) && !flagBool(args.flags, "force", "f")) {
      console.error(`Refusing to overwrite ${out} (use --force).`);
      process.exit(1);
    }
    writeFileSync(out, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n");
    console.error(`Wrote ${out}`);
    return;
  }

  if (args.cmd === "hook") {
    const out = flagStr(args.flags, "out", "o") ?? "herdr-hook.js";
    const res = writeHook(out);
    console.error(`Wrote hook script: ${res.scriptPath}\n`);
    console.error(`Add this to your Claude settings.json (merge into existing "hooks"):\n`);
    console.error(res.settingsSnippet);
    return;
  }

  if (args.cmd === "settings") {
    const path = flagStr(args.flags, "config", "c") ?? defaultSettingsPath();
    const s = readClaudeSettings(path);
    console.error(`Source: ${s.sourcePath ?? "(none)"}`);
    console.error(`defaultMode: ${s.defaultMode ?? "(unset)"}`);
    console.error(`allow: ${s.allow.length}, deny: ${s.deny.length}, ask: ${s.ask.length}`);
    if (s.deny.length) console.error(`\nSample deny:\n  ${s.deny.slice(0, 10).join("\n  ")}`);
    return;
  }

  if (args.cmd !== "run") {
    console.error(`Unknown command: ${args.cmd}\n`);
    process.stdout.write(HELP);
    process.exit(1);
  }

  // run
  const configPath = resolveConfigPath(flagStr(args.flags, "config", "c"));
  const loaded = loadConfig(configPath);
  loaded.config = applyOverrides(loaded.config, args.flags);

  const command = flagStr(args.flags, "cmd") ?? "claude";
  const bannerParts = [
    `herdr: wrapping "${command}"`,
    loaded.config.autoApprove ? `auto-approve=${loaded.config.defaultDecision}` : "pass-through",
    loaded.config.dryRun ? "DRY-RUN" : "",
    `kinds=[${loaded.config.promptKinds.join(",")}]`,
    loaded.seededFrom ? `seeded=${loaded.config.allow.length + loaded.rules.allow.length}a/${loaded.rules.deny.length}d/${loaded.rules.ask.length}k` : "no-seed",
  ].filter(Boolean);
  process.stderr.write(`\x1b[2m${bannerParts.join("  |  ")}\x1b[0m\r\n`);

  const code = await run({ command, commandArgs: args.rest, loaded });
  process.exit(code);
}

main().catch((err) => {
  console.error(`herdr: ${(err as Error).message}`);
  process.exit(1);
});
