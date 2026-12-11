import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * herdr `[[startup]]` hook: one-shot. It must return promptly, so it does NOT
 * run the watcher inline — it spawns the watcher detached and exits. A pidfile
 * in HERDR_PLUGIN_STATE_DIR keeps a single watcher per server instance.
 */

const root = process.env.HERDR_PLUGIN_ROOT ?? process.cwd();
const stateDir = process.env.HERDR_PLUGIN_STATE_DIR ?? root;
const pidFile = join(stateDir, "watcher.pid");
const watcher = join(root, "dist", "watcher.js");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function existingWatcher(): boolean {
  if (!existsSync(pidFile)) return false;
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 && alive(pid);
}

function launch(): void {
  // cwd = state dir, not the install checkout: a process's cwd locks that dir on
  // Windows, which blocks herdr from cleaning the old install generation on the
  // next update (os error 32). The watcher needs no particular cwd.
  const child = spawn(process.execPath, [watcher], {
    detached: true,
    stdio: "ignore",
    cwd: stateDir,
    env: process.env,
  });
  child.unref();
  if (child.pid) {
    try {
      writeFileSync(pidFile, String(child.pid));
    } catch {
      /* best effort */
    }
  }
}

function stopExisting(): void {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid);
    } catch {
      /* already gone */
    }
  }
}

if (!existsSync(watcher)) {
  process.stderr.write(`herdr-allow-once: build missing (${watcher}); run npm run build\n`);
  process.exit(1);
}

const mode = process.argv[2]; // "", "start", "restart"
if (mode === "restart") {
  stopExisting();
  launch();
  process.stdout.write("herdr-allow-once: watcher restarted\n");
} else if (existingWatcher()) {
  process.stdout.write("herdr-allow-once: watcher already running\n");
} else {
  launch();
  process.stdout.write("herdr-allow-once: watcher started\n");
}
process.exit(0);
