import { spawnSync } from "node:child_process";
import { configFilePath, ensureStarterConfig } from "./config.js";

/**
 * `edit` pane entrypoint: open the plugin's config.json in the user's editor,
 * inside a herdr split pane. Creates a commented starter file first if none
 * exists. The watcher hot-reloads the file on save (mtime poll), so edits apply
 * without a restart.
 *
 * Editor: $VISUAL, else $EDITOR, else a sane per-platform default. Set $EDITOR in
 * your herdr/shell env for anything other than the default.
 */
function pickEditor(): string {
  return (
    process.env.VISUAL ||
    process.env.EDITOR ||
    (process.platform === "win32" ? "notepad" : "vi")
  );
}

function main(): void {
  const path = configFilePath();
  if (!path) {
    process.stderr.write(
      "herdr-allow-once: no HERDR_PLUGIN_CONFIG_DIR — run this as a herdr pane/action.\n",
    );
    process.exit(1);
  }

  const { wrote } = ensureStarterConfig(path);
  if (wrote) process.stdout.write(`herdr-allow-once: created ${path}\n`);

  const editor = pickEditor();
  const r = spawnSync(editor, [path], { stdio: "inherit" });
  if (r.error) {
    process.stderr.write(
      `herdr-allow-once: could not launch editor "${editor}" (${r.error.message}).\n` +
        `Set $EDITOR, or edit ${path} directly.\n`,
    );
    process.exit(1);
  }
  process.exit(r.status ?? 0);
}

main();
