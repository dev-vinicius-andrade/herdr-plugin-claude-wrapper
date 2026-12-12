import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Shared runtime state between the watcher and the actions/panel, kept in
 * HERDR_PLUGIN_STATE_DIR. Split into separate files to avoid write clashes:
 *   - `pause.json`   : which spaces (and the global switch) are paused
 *   - `runtime.json` : heartbeat + recent decisions, written by the watcher
 *
 * Pausing is PER SPACE. A "space" is one herdr workspace on one session,
 * keyed `<session>:<workspace_id>` (workspace ids like `w1` repeat across
 * sessions, so the session name namespaces them). prefix+a toggles only the
 * space it was pressed in; the watcher gates each pane by its own space. A
 * global switch remains for a toggle invoked with no workspace context.
 */

export function stateDir(): string {
  return process.env.HERDR_PLUGIN_STATE_DIR ?? process.env.HERDR_PLUGIN_ROOT ?? process.cwd();
}

const pauseFile = (dir = stateDir()) => join(dir, "pause.json");
/** Pre-0.5.0 global flag: presence meant "paused everywhere". Migrated on write. */
const legacyDisabledFlag = (dir = stateDir()) => join(dir, "disabled");

export interface PauseState {
  /** When true, every space is paused regardless of `spaces`. */
  global: boolean;
  /** Keys (`<session>:<workspace_id>`) of individually paused spaces. */
  spaces: string[];
}

export function spaceKey(session: string, workspaceId: string): string {
  return `${session}:${workspaceId}`;
}

export function readPause(dir = stateDir()): PauseState {
  let st: PauseState = { global: false, spaces: [] };
  const f = pauseFile(dir);
  if (existsSync(f)) {
    try {
      const j = JSON.parse(readFileSync(f, "utf8")) as Partial<PauseState>;
      st = {
        global: !!j.global,
        spaces: Array.isArray(j.spaces) ? j.spaces.filter((x): x is string => typeof x === "string") : [],
      };
    } catch {
      /* corrupt file -> treat as all-enabled */
    }
  }
  // Honour a pre-0.5.0 `disabled` flag as a global pause until the next write.
  if (existsSync(legacyDisabledFlag(dir))) st.global = true;
  return st;
}

function writePause(st: PauseState, dir = stateDir()): void {
  try {
    writeFileSync(
      pauseFile(dir),
      JSON.stringify({ global: st.global, spaces: [...new Set(st.spaces)] }),
    );
    // Once we own pause.json, drop the legacy flag so it can't pin global on.
    const legacy = legacyDisabledFlag(dir);
    if (existsSync(legacy)) rmSync(legacy, { force: true });
  } catch {
    /* best effort */
  }
}

/** A space answers prompts unless globally paused or individually paused. */
export function isSpaceEnabled(key: string, dir = stateDir()): boolean {
  const st = readPause(dir);
  return !st.global && !st.spaces.includes(key);
}

export function setSpaceEnabled(key: string, enabled: boolean, dir = stateDir()): void {
  const st = readPause(dir);
  const set = new Set(st.spaces);
  if (enabled) set.delete(key);
  else set.add(key);
  writePause({ global: st.global, spaces: [...set] }, dir);
}

/** Global pause, used by a toggle invoked without a workspace context. */
export function isGloballyEnabled(dir = stateDir()): boolean {
  return !readPause(dir).global;
}

export function setGloballyEnabled(enabled: boolean, dir = stateDir()): void {
  const st = readPause(dir);
  writePause({ global: !enabled, spaces: st.spaces }, dir);
}

// --- Back-compat aliases (global scope), for any caller not space-aware. ---
export function isEnabled(dir = stateDir()): boolean {
  return isGloballyEnabled(dir);
}
export function setEnabled(enabled: boolean, dir = stateDir()): void {
  setGloballyEnabled(enabled, dir);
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

const runtimeFile = (dir = stateDir()) => join(dir, "runtime.json");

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
