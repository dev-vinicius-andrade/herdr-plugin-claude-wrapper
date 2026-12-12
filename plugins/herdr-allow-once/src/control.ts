import {
  isSpaceEnabled,
  setSpaceEnabled,
  isGloballyEnabled,
  setGloballyEnabled,
  spaceKey,
} from "./state.js";
import { resolveSocketPath, requestOnce } from "./herdr.js";

/**
 * enable / disable / toggle the watcher's answering, live (no restart).
 *
 * Scope is PER SPACE: herdr injects the caller's HERDR_SESSION and
 * HERDR_WORKSPACE_ID into the action, so prefix+a toggles only the space it was
 * pressed in. If no workspace context is present (e.g. invoked from a non-space
 * context), it falls back to the global switch.
 */
async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "enable" && mode !== "disable" && mode !== "toggle") {
    process.stderr.write("usage: control <enable|disable|toggle>\n");
    process.exit(2);
    return;
  }

  const session = process.env.HERDR_SESSION;
  const workspace = process.env.HERDR_WORKSPACE_ID;
  const perSpace = Boolean(session && workspace);
  const key = perSpace ? spaceKey(session!, workspace!) : null;

  const current = perSpace ? isSpaceEnabled(key!) : isGloballyEnabled();
  const next = mode === "enable" ? true : mode === "disable" ? false : !current;

  if (perSpace) setSpaceEnabled(key!, next);
  else setGloballyEnabled(next);

  const scope = perSpace ? `this space (${key})` : "all spaces";
  process.stdout.write(`herdr-allow-once: ${next ? "ENABLED" : "DISABLED"} — ${scope}\n`);

  // Best-effort toast (silently ignored if herdr notifications are off).
  try {
    const sp = resolveSocketPath();
    await requestOnce(sp, "notification.show", {
      title: "herdr-allow-once",
      body: `auto allow-once ${next ? "ON" : "OFF"} for ${perSpace ? "this space" : "all spaces"}`,
      sound: "none",
    });
  } catch {
    /* ignore */
  }
}

void main();
