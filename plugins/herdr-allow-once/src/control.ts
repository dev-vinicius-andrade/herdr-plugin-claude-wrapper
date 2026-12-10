import { isEnabled, setEnabled } from "./state.js";
import { resolveSocketPath, requestOnce } from "./herdr.js";

/** enable / disable / toggle the watcher's answering, live (no restart). */
async function main(): Promise<void> {
  const mode = process.argv[2];
  const current = isEnabled();
  let next: boolean;
  if (mode === "enable") next = true;
  else if (mode === "disable") next = false;
  else if (mode === "toggle") next = !current;
  else {
    process.stderr.write("usage: control <enable|disable|toggle>\n");
    process.exit(2);
    return;
  }

  setEnabled(next);
  const word = next ? "ENABLED" : "DISABLED";
  process.stdout.write(`herdr-allow-once: ${word}\n`);

  // Best-effort toast (silently ignored if herdr notifications are off).
  try {
    const sp = resolveSocketPath();
    await requestOnce(sp, "notification.show", {
      title: "herdr-allow-once",
      body: next ? "auto allow-once is ON" : "auto allow-once is OFF",
      sound: "none",
    });
  } catch {
    /* ignore */
  }
}

void main();
