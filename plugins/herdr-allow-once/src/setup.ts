import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { STARTER_CONFIG } from "./config.js";
import { ensureKeyDescription, retargetKeyCommand } from "./tomlpatch.js";
import { launcherFileName, launcherScript, launcherCommand, isLauncherCommand } from "./launcher.js";

/**
 * Install-time setup. Runs as the last `[[build]]` step (so it executes in the
 * invoking shell's env, where node is on PATH even under fnm/nvm — unlike the
 * server env that `[[startup]]` runs in), and is also exposed as a `setup`
 * action for re-running or for `herdr plugin link` installs (which skip build).
 *
 * It does the config wiring herdr has no manifest hook for:
 *   1. binds the toggle to `prefix+a` in the user's config.toml,
 *   2. adds the `$allow_once` sidebar badge row (delete the row to hide it),
 * then starts the watcher immediately. Enable-by-default is already the
 * watcher's behaviour (state.ts: no `disabled` flag == on), so there is no
 * enable step.
 *
 * Every config.toml edit is idempotent and makes a timestamped backup first.
 */

const PLUGIN_ID = "dev-vinicius-andrade.herdr-allow-once";
const TOGGLE_COMMAND = `${PLUGIN_ID}.toggle`;
const TOGGLE_KEY = "prefix+a";
const EDIT_KEY = "prefix+e";
// Up to 0.10.1 the panel keys were `shell` commands asking herdr to open our
// manifest pane (`herdr plugin pane open …`). herdr starts that pane with the
// server's PATH, where `node` is often missing under fnm/nvm/volta, so the keys
// did nothing. They are now `pane` commands running a launcher that knows
// node's absolute path (launcher.ts). These two strings identify the old form.
const EDIT_OPEN_CMD = `herdr plugin pane open --plugin ${PLUGIN_ID} --entrypoint config`;
const MISSED_KEY = "prefix+m";
const MISSED_OPEN_CMD = `herdr plugin pane open --plugin ${PLUGIN_ID} --entrypoint missed`;
// Shown by herdr's keybind help (prefix+?); without one a binding reads "custom command".
const TOGGLE_DESCRIPTION = "herdr-allow-once: toggle auto-accept (current space)";
const EDIT_DESCRIPTION = "herdr-allow-once: rules and settings";
const MISSED_DESCRIPTION = "herdr-allow-once: prompts it did not answer";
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

/** Where loadConfig() looks for config.json. Prefer herdr's own env. */
function configDir(): string {
  if (process.env.HERDR_PLUGIN_CONFIG_DIR) return process.env.HERDR_PLUGIN_CONFIG_DIR;
  return join(herdrBaseDir(), "plugins", "config", PLUGIN_ID);
}

const pluginRoot = process.env.HERDR_PLUGIN_ROOT ?? process.cwd();

// ---- config.toml patching --------------------------------------------------

interface PatchResult {
  path: string;
  existed: boolean;
  backup: string | null;
  changed: boolean;
  keybinding: "added" | "already-ours" | "key-taken";
  editKeybinding: "added" | "already-ours" | "key-taken" | "updated";
  missedKeybinding: "added" | "already-ours" | "key-taken" | "updated";
  /** Keys of ours that had no description (bound by an older version) and got one. */
  described: string[];
  badge: "added" | "already-present" | "needs-manual";
}

const KEYBINDING_BLOCK = `
[[keys.command]]
key = "${TOGGLE_KEY}"
type = "plugin_action"
command = "${TOGGLE_COMMAND}"
description = "${TOGGLE_DESCRIPTION}"
`;

/** Keybind table that opens the panel through the launcher. */
function panelBlock(key: string, command: string, description: string): string {
  return `[[keys.command]]
key = "${key}"
type = "pane"
command = ${JSON.stringify(command)}
description = "${description}"
`;
}

/** Write the launcher (see launcher.ts) and return its path. */
function writeLauncher(): string {
  const dir = configDir();
  const path = join(dir, launcherFileName(process.platform));
  let node = process.execPath;
  try {
    // fnm/nvm hand out per-shell or switchable links; the target outlives them.
    node = realpathSync(process.execPath);
  } catch {
    /* keep execPath */
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path,
    launcherScript(process.platform, { node, pluginRoot: resolve(pluginRoot), configDir: dir, stateDir: stateDir() }),
  );
  if (process.platform !== "win32") chmodSync(path, 0o755);
  return path;
}

const SIDEBAR_BLOCK = `
# herdr-allow-once badge. Delete this [ui.sidebar.spaces] block (or just the
# $${INDICATOR_TOKEN} token) to hide the on/off badge from the sidebar.
[ui.sidebar.spaces]
rows = [
    ["state_icon", "workspace", { token = "$${INDICATOR_TOKEN}", fg = "#a6e3a1" }],
    ["branch", "git_status"],
]
`;

/** True if the file already binds `key` to something (ours or not). */
function keyAlreadyUsed(text: string, key: string): boolean {
  const esc = key.replace(/[+]/g, "\\+");
  return new RegExp(`\\bkey\\s*=\\s*"${esc}"`, "i").test(text);
}

function patchConfig(): PatchResult {
  const path = configTomlPath();
  const existed = existsSync(path);
  const original = existed ? readFileSync(path, "utf8") : "";
  let text = original;

  // --- toggle keybinding (prefix+a) ---
  let keybinding: PatchResult["keybinding"];
  if (text.includes(TOGGLE_COMMAND)) {
    keybinding = "already-ours";
  } else if (keyAlreadyUsed(text, TOGGLE_KEY)) {
    keybinding = "key-taken"; // don't steal a key the user already bound
  } else {
    text = ensureTrailingBlank(text) + KEYBINDING_BLOCK.trimStart() + "\n";
    keybinding = "added";
  }

  // --- panel keybindings (prefix+e rules, prefix+m missed prompts) ---
  const launcher = writeLauncher();
  const isMissed = (c: string) => c === MISSED_OPEN_CMD || (isLauncherCommand(c) && /\smissed$/.test(c));
  const isEdit = (c: string) => c === EDIT_OPEN_CMD || (isLauncherCommand(c) && !/\smissed$/.test(c));
  const panelKey = (key: string, isOurs: (c: string) => boolean, command: string, description: string) => {
    const r = retargetKeyCommand(text, isOurs, "pane", command);
    if (r.found > 0) {
      text = r.text;
      return r.changed ? "updated" : "already-ours";
    }
    if (keyAlreadyUsed(text, key)) return "key-taken";
    text = ensureTrailingBlank(text) + panelBlock(key, command, description) + "\n";
    return "added";
  };
  const editCommand = launcherCommand(process.platform, launcher);
  const missedCommand = launcherCommand(process.platform, launcher, "missed");
  const editKeybinding: PatchResult["editKeybinding"] = panelKey(EDIT_KEY, isEdit, editCommand, EDIT_DESCRIPTION);
  const missedKeybinding: PatchResult["missedKeybinding"] = panelKey(MISSED_KEY, isMissed, missedCommand, MISSED_DESCRIPTION);

  // --- descriptions for bindings of ours written by a version that set none ---
  const described: string[] = [];
  for (const [key, command, description] of [
    [TOGGLE_KEY, TOGGLE_COMMAND, TOGGLE_DESCRIPTION],
    [EDIT_KEY, editCommand, EDIT_DESCRIPTION],
    [MISSED_KEY, missedCommand, MISSED_DESCRIPTION],
  ] as const) {
    const r = ensureKeyDescription(text, command, description);
    if (r.added) {
      text = r.text;
      described.push(key);
    }
  }

  // --- sidebar badge --- (enabled by default; user deletes the row to hide it)
  let badge: PatchResult["badge"];
  if (text.includes(`$${INDICATOR_TOKEN}`)) {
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

  return { path, existed, backup, changed, keybinding, editKeybinding, missedKeybinding, described, badge };
}

function ensureTrailingBlank(text: string): string {
  if (text.length === 0) return "";
  if (text.endsWith("\n\n")) return text;
  if (text.endsWith("\n")) return text + "\n";
  return text + "\n\n";
}

// ---- rules scaffold --------------------------------------------------------

/** Write a commented-by-example starter config.json if the user has none. */
function scaffoldConfig(): { path: string; wrote: boolean } {
  const path = join(configDir(), "config.json");
  if (existsSync(path)) return { path, wrote: false };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(STARTER_CONFIG, null, 2) + "\n");
  return { path, wrote: true };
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

/** Block the (short-lived) setup process for ms without a busy spin. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Always (re)start: a stale watcher from a previous install keeps its cwd in the
 * old install checkout, so herdr's post-install cleanup can't delete that dir
 * ("cleanup deferred: os error 32" on Windows) and the old build keeps running.
 * Killing it here releases the lock before cleanup and guarantees the freshly
 * installed build is what runs.
 */
function startWatcher(dir: string): "started" | "restarted" | "missing-build" {
  const pidFile = join(dir, "watcher.pid");
  const watcher = join(pluginRoot, "dist", "watcher.js");
  if (!existsSync(watcher)) return "missing-build";

  let replaced = false;
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0 && alive(pid)) {
      try {
        process.kill(pid);
        replaced = true;
      } catch {
        /* already gone */
      }
      // Wait for the OS to release the old process's handles on the old dir,
      // so herdr's cleanup (after build) can remove it. Bounded.
      for (let i = 0; i < 30 && alive(pid); i++) sleepSync(50);
    }
  }

  mkdirSync(dir, { recursive: true });
  // cwd = the stable state dir, NOT the install checkout: a process's cwd locks
  // that directory on Windows, and herdr must be able to delete the old install
  // generation on the next update ("cleanup deferred: os error 32"). The watcher
  // resolves everything by absolute path + env, so its cwd is free to move.
  const child = spawn(process.execPath, [watcher], {
    detached: true,
    stdio: "ignore",
    cwd: dir,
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
  return replaced ? "restarted" : "started";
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
  const rules = scaffoldConfig();
  const watcher = startWatcher(dir);
  writeProbe(dir, { patch, rules, watcher });

  const out: string[] = ["herdr-allow-once: setup"];
  out.push(`  config:    ${patch.path}${patch.existed ? "" : " (created)"}`);
  if (patch.backup) out.push(`  backup:    ${patch.backup}`);
  const keyLine = (key: string, st: PatchResult["editKeybinding"], what: string) =>
    `  keybinding ${key}: ${
      st === "added"
        ? `added (${what})`
        : st === "already-ours"
          ? "already set"
          : st === "updated"
            ? `updated (${what}; now starts node by its full path)`
            : `NOT added — "${key}" already bound to something else`
    }`;
  out.push(keyLine(TOGGLE_KEY, patch.keybinding, "toggle, current space"));
  out.push(keyLine(EDIT_KEY, patch.editKeybinding, "edit rules"));
  out.push(keyLine(MISSED_KEY, patch.missedKeybinding, "prompts it did not answer"));
  if (patch.described.length) {
    out.push(`  keybinding description added (shown by prefix+?): ${patch.described.join(", ")}`);
  }
  out.push(
    `  badge:     ${
      patch.badge === "added"
        ? "added ($" + INDICATOR_TOKEN + " sidebar row; delete the row to hide)"
        : patch.badge === "already-present"
          ? "already present"
          : "add manually — you have a custom [ui.sidebar.spaces]; put " +
            `{ token = "$${INDICATOR_TOKEN}", fg = "#a6e3a1" } in a row`
    }`,
  );
  out.push(
    `  rules:     ${
      rules.wrote ? `starter config written — edit ${rules.path}` : `${rules.path} (kept)`
    }`,
  );
  out.push(
    `  watcher:   ${
      watcher === "started"
        ? "started"
        : watcher === "restarted"
          ? "restarted (replaced previous)"
          : "NOT started (build missing — run npm run build)"
    }`,
  );
  if (patch.changed) {
    out.push("  → run `herdr server reload-config` (or Ctrl+B Shift+R, or relaunch herdr) to load the keybinding/badge.");
  }
  process.stdout.write(out.join("\n") + "\n");
}

main();
