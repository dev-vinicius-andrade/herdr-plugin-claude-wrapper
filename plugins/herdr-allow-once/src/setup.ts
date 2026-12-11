import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Install-time setup. Runs as the last `[[build]]` step (so it executes in the
 * invoking shell's env, where node is on PATH even under fnm/nvm — unlike the
 * server env that `[[startup]]` runs in), and is also exposed as a `setup`
 * action for re-running or for `herdr plugin link` installs (which skip build).
 *
 * It does the config wiring herdr has no manifest hook for:
 *   1. binds the toggle to `prefix+a` in the user's config.toml,
 *   2. adds the `$allow_once` sidebar badge row (unless opted out),
 * then starts the watcher immediately. Enable-by-default is already the
 * watcher's behaviour (state.ts: no `disabled` flag == on), so there is no
 * enable step.
 *
 * Every config.toml edit is idempotent and makes a timestamped backup first.
 */

const PLUGIN_ID = "dev-vinicius-andrade.herdr-allow-once";
const TOGGLE_COMMAND = `${PLUGIN_ID}.toggle`;
const TOGGLE_KEY = "prefix+a";
const INDICATOR_TOKEN = "allow_once";

// ---- path resolution (mirrors herdr's own layout) --------------------------

function herdrBaseDir(): string {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "herdr");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr");
}

function configTomlPath(): string {
  return process.env.HERDR_CONFIG ?? join(herdrBaseDir(), "config.toml");
}

/** Where the watcher keeps its pidfile / runtime state. Prefer herdr's own env. */
function stateDir(): string {
  if (process.env.HERDR_PLUGIN_STATE_DIR) return process.env.HERDR_PLUGIN_STATE_DIR;
  const base =
    process.platform === "win32"
      ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "herdr")
      : join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "herdr");
  return join(base, "plugins", PLUGIN_ID);
}

const pluginRoot = process.env.HERDR_PLUGIN_ROOT ?? process.cwd();

// ---- config.toml patching --------------------------------------------------

interface PatchResult {
  path: string;
  existed: boolean;
  backup: string | null;
  changed: boolean;
  keybinding: "added" | "already-ours" | "key-taken";
  badge: "added" | "already-present" | "skipped-opt-out" | "needs-manual";
}

const KEYBINDING_BLOCK = `
[[keys.command]]
key = "${TOGGLE_KEY}"
type = "plugin_action"
command = "${TOGGLE_COMMAND}"
description = "toggle herdr-allow-once"
`;

const SIDEBAR_BLOCK = `
[ui.sidebar.spaces]
rows = [
    ["state_icon", "workspace", { token = "$${INDICATOR_TOKEN}", fg = "#a6e3a1" }],
    ["branch", "git_status"],
]
`;

function badgeOptOut(): boolean {
  return (
    process.env.HERDR_ALLOW_ONCE_NO_BADGE === "1" ||
    process.env.HERDR_ALLOW_ONCE_NO_INDICATOR === "1"
  );
}

/** True if the file already binds something to `prefix+a` (ours or not). */
function keyAlreadyUsed(text: string): boolean {
  return /\bkey\s*=\s*"prefix\+a"/i.test(text);
}

function patchConfig(): PatchResult {
  const path = configTomlPath();
  const existed = existsSync(path);
  const original = existed ? readFileSync(path, "utf8") : "";
  let text = original;

  // --- keybinding ---
  let keybinding: PatchResult["keybinding"];
  if (text.includes(TOGGLE_COMMAND)) {
    keybinding = "already-ours";
  } else if (keyAlreadyUsed(text)) {
    keybinding = "key-taken"; // don't steal a key the user already bound
  } else {
    text = ensureTrailingBlank(text) + KEYBINDING_BLOCK.trimStart() + "\n";
    keybinding = "added";
  }

  // --- sidebar badge ---
  let badge: PatchResult["badge"];
  if (badgeOptOut()) {
    badge = "skipped-opt-out";
  } else if (text.includes(`$${INDICATOR_TOKEN}`)) {
    badge = "already-present";
  } else if (!/\[ui\.sidebar\.spaces\]/.test(text)) {
    text = ensureTrailingBlank(text) + SIDEBAR_BLOCK.trimStart() + "\n";
    badge = "added";
  } else {
    // A custom [ui.sidebar.spaces] already exists — can't safely merge a token
    // into the user's own rows; leave a note instead.
    badge = "needs-manual";
  }

  const changed = text !== original;
  let backup: string | null = null;
  if (changed) {
    mkdirSync(dirname(path), { recursive: true });
    if (existed) {
      backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      copyFileSync(path, backup);
    }
    writeFileSync(path, text);
  }

  return { path, existed, backup, changed, keybinding, badge };
}

function ensureTrailingBlank(text: string): string {
  if (text.length === 0) return "";
  if (text.endsWith("\n\n")) return text;
  if (text.endsWith("\n")) return text + "\n";
  return text + "\n\n";
}

// ---- watcher start ---------------------------------------------------------

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startWatcher(dir: string): "started" | "already-running" | "missing-build" {
  const pidFile = join(dir, "watcher.pid");
  const watcher = join(pluginRoot, "dist", "watcher.js");
  if (!existsSync(watcher)) return "missing-build";

  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) return "already-running";
  }

  mkdirSync(dir, { recursive: true });
  const child = spawn(process.execPath, [watcher], {
    detached: true,
    stdio: "ignore",
    cwd: pluginRoot,
    env: { ...process.env, HERDR_PLUGIN_STATE_DIR: dir, HERDR_PLUGIN_ROOT: pluginRoot },
  });
  child.unref();
  if (child.pid) {
    try {
      writeFileSync(pidFile, String(child.pid));
    } catch {
      /* best effort */
    }
  }
  return "started";
}

// ---- one-time env probe ----------------------------------------------------
// Records what env/cwd herdr handed the build step, so we can confirm the
// state-dir assumptions on a real install. Harmless; overwritten each run.

function writeProbe(dir: string, extra: Record<string, unknown>): void {
  try {
    mkdirSync(dir, { recursive: true });
    const herdrEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith("HERDR") && typeof v === "string") herdrEnv[k] = v;
    }
    writeFileSync(
      join(dir, "setup-debug.json"),
      JSON.stringify(
        {
          ts: new Date().toISOString(),
          platform: process.platform,
          cwd: process.cwd(),
          execPath: process.execPath,
          pluginRoot,
          resolvedStateDir: dir,
          herdrEnv,
          ...extra,
        },
        null,
        2,
      ),
    );
  } catch {
    /* best effort */
  }
}

// ---- main ------------------------------------------------------------------

function main(): void {
  const dir = stateDir();
  const patch = patchConfig();
  const watcher = startWatcher(dir);
  writeProbe(dir, { patch, watcher });

  const out: string[] = ["herdr-allow-once: setup"];
  out.push(`  config:    ${patch.path}${patch.existed ? "" : " (created)"}`);
  if (patch.backup) out.push(`  backup:    ${patch.backup}`);
  out.push(
    `  keybinding ${TOGGLE_KEY}: ${
      patch.keybinding === "added"
        ? "added"
        : patch.keybinding === "already-ours"
          ? "already set"
          : `NOT added — "${TOGGLE_KEY}" already bound to something else`
    }`,
  );
  out.push(
    `  badge:     ${
      patch.badge === "added"
        ? "added ($" + INDICATOR_TOKEN + " sidebar row)"
        : patch.badge === "already-present"
          ? "already present"
          : patch.badge === "skipped-opt-out"
            ? "skipped (opt-out)"
            : "add manually — you have a custom [ui.sidebar.spaces]; put " +
              `{ token = "$${INDICATOR_TOKEN}", fg = "#a6e3a1" } in a row`
    }`,
  );
  out.push(
    `  watcher:   ${
      watcher === "started"
        ? "started"
        : watcher === "already-running"
          ? "already running"
          : "NOT started (build missing — run npm run build)"
    }`,
  );
  if (patch.changed) {
    out.push("  → relaunch herdr (or Ctrl+B Shift+R) to load the keybinding/badge.");
  }
  process.stdout.write(out.join("\n") + "\n");
}

main();
