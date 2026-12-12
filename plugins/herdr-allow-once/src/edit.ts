import { spawnSync } from "node:child_process";
import { configFilePath, ensureStarterConfig } from "./config.js";

/**
 * `config` pane entrypoint. By default it launches the interactive config panel
 * (./tui.js): list the prompts the watcher saw and turn any into an allow/deny/
 * ask rule without typing a pattern, manage rules, and toggle auto-accept /
 * acceptRecommended. Edits write config.json, which the watcher hot-reloads.
 *
 * Set HERDR_ALLOW_ONCE_RAW_EDIT=1 to skip the panel and open config.json
 * directly in $VISUAL / $EDITOR (falls back to notepad on Windows, else vi).
 */
function rawEdit(): void {
  const path = configFilePath();
  if (!path) {
    process.stderr.write("herdr-allow-once: no HERDR_PLUGIN_CONFIG_DIR — run this as a herdr pane.\n");
    process.exit(1);
  }
  const { wrote } = ensureStarterConfig(path);
  if (wrote) process.stdout.write(`herdr-allow-once: created ${path}\n`);
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
  const r = spawnSync(editor, [path], { stdio: "inherit" });
  if (r.error) {
    process.stderr.write(
      `herdr-allow-once: could not launch editor "${editor}" (${r.error.message}).\nEdit ${path} directly.\n`,
    );
    process.exit(1);
  }
  process.exit(r.status ?? 0);
}

if (process.env.HERDR_ALLOW_ONCE_RAW_EDIT === "1") {
  rawEdit();
} else {
  // Launch the interactive panel (runs on import).
  require("./tui.js");
}
