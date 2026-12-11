import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Shared runtime state between the watcher and the actions/panel, kept in
 * HERDR_PLUGIN_STATE_DIR. Split into two files to avoid write clashes:
 *   - `disabled`      : presence means paused (default = enabled)
 *   - `runtime.json`  : heartbeat + recent decisions, written by the watcher
 */

export function stateDir(): string {
  return process.env.HERDR_PLUGIN_STATE_DIR ?? process.env.HERDR_PLUGIN_ROOT ?? process.cwd();
}

const disabledFlag = (dir = stateDir()) => join(dir, "disabled");
const runtimeFile = (dir = stateDir()) => join(dir, "runtime.json");

export function isEnabled(dir = stateDir()): boolean {
  return !existsSync(disabledFlag(dir));
}

export function setEnabled(enabled: boolean, dir = stateDir()): void {
  const f = disabledFlag(dir);
  if (enabled) {
    if (existsSync(f)) rmSync(f, { force: true });
  } else {
    writeFileSync(f, new Date().toISOString());
  }
}

export interface Decision {
  ts: string;
  pane: string;
  action: string;
  detail: string;
}

export interface Runtime {
  startedAt: string;
  lastPollTs: number;
  pid: number;
  /** true if at least one session socket responded on the last poll. */
  serverUp: boolean;
  answered: number;
  recent: Decision[];
  /** Session names reachable on the last poll (0.9.5 multi-session). */
  sessions?: string[];
}

export function readRuntime(dir = stateDir()): Runtime | null {
  const f = runtimeFile(dir);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8")) as Runtime;
  } catch {
    return null;
  }
}

export function writeRuntime(rt: Runtime, dir = stateDir()): void {
  try {
    writeFileSync(runtimeFile(dir), JSON.stringify(rt));
  } catch {
    /* best effort */
  }
}
