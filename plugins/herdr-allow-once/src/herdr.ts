import * as net from "node:net";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Minimal client for the herdr socket API: newline-delimited JSON over a local
 * socket (Unix domain socket, or a Windows named pipe).
 *
 * The server treats each non-subscription request as one-shot: it answers and
 * closes the connection. So every call opens its own connection. (This also
 * makes the watcher resilient — a herdr restart just fails the next poll.)
 *
 * Request:  {"id":"req_1","method":"pane.list","params":{}}
 * Response: {"id":"req_1","result":{"type":"pane_list","panes":[...]}}
 *           {"id":"req_1","error":{"code":"...","message":"..."}}
 */

/** herdr's base config dir: %APPDATA%\herdr on Windows, ~/.config/herdr else. */
export function herdrBaseDir(): string {
  if (process.platform === "win32") {
    return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "herdr");
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "herdr");
}

export function resolveSocketPath(override?: string | null): string {
  if (override) return override;
  if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH;
  const name = process.env.HERDR_SESSION;
  const base = herdrBaseDir();
  return name ? join(base, "sessions", name, "herdr.sock") : join(base, "herdr.sock");
}

/**
 * All herdr control sockets to watch. herdr 0.9.5 runs one server per session,
 * each with its own socket at `<base>/sessions/<name>/herdr.sock` — there is no
 * single global socket anymore. A single watcher covers every session by polling
 * all of them, re-reading the set each tick so sessions that start or stop are
 * picked up automatically.
 *
 * Precedence:
 *   - explicit override (config.socketPath) wins and pins to that one socket;
 *   - otherwise every `sessions/<name>/herdr.sock` plus, if set, the injected
 *     HERDR_SOCKET_PATH (so a startup/action-spawned watcher still covers its own
 *     session even if its dir hasn't materialised yet);
 *   - if none are found, fall back to the legacy single-socket layout so older
 *     herdr (pre-session-split) still works.
 */
export function discoverSockets(override?: string | null): string[] {
  if (override) return [override];

  const out = new Set<string>();
  const sessionsDir = join(herdrBaseDir(), "sessions");
  try {
    for (const ent of readdirSync(sessionsDir, { withFileTypes: true })) {
      if (ent.isDirectory()) out.add(join(sessionsDir, ent.name, "herdr.sock"));
    }
  } catch {
    /* no sessions dir — older herdr, or none up yet */
  }
  if (process.env.HERDR_SOCKET_PATH) out.add(process.env.HERDR_SOCKET_PATH);
  if (out.size === 0) out.add(resolveSocketPath(override));
  return [...out];
}

/** Human label for a socket: its session name, else the file's dir. */
export function sessionLabel(socketPath: string): string {
  const parts = socketPath.replace(/[\\/]+$/, "").split(/[\\/]/);
  const i = parts.lastIndexOf("sessions");
  const named = i >= 0 ? parts[i + 1] : undefined;
  if (named) return named;
  return parts[parts.length - 2] ?? socketPath;
}

/**
 * Node's net can't connect to herdr's `.sock` file directly on Windows — herdr
 * (Rust `interprocess`) exposes the local socket as a named pipe whose name is
 * the full socket path: `\\.\pipe\<path>`. Map it here. On Unix the AF_UNIX path
 * is used as-is.
 */
export function socketEndpoint(socketPath: string): string {
  if (process.platform !== "win32") return socketPath;
  if (/^\\\\[.?]\\pipe\\/i.test(socketPath)) return socketPath; // already a pipe
  return "\\\\.\\pipe\\" + socketPath;
}

let seq = 0;

/** One request on its own connection; resolves the `result` object, rejects on error. */
export function requestOnce<T = Record<string, unknown>>(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 4000,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = `req_${++seq}`;
    const sock = net.createConnection(socketEndpoint(socketPath));
    sock.setEncoding("utf8");
    let buf = "";
    let done = false;

    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      fn();
    };

    const timer = setTimeout(() => finish(() => reject(new Error(`timeout: ${method}`))), timeoutMs);

    sock.once("connect", () => sock.write(JSON.stringify({ id, method, params }) + "\n"));
    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        finish(() => reject(new Error("invalid response JSON")));
        return;
      }
      if (msg.error) {
        const e = msg.error as { code?: string; message?: string };
        finish(() => reject(new Error(`${e.code ?? "error"}: ${e.message ?? "herdr error"}`)));
      } else {
        finish(() => resolve((msg.result ?? {}) as T));
      }
    });
    sock.on("error", (e) => finish(() => reject(e as Error)));
    sock.on("close", () => finish(() => reject(new Error("socket closed before response"))));
  });
}

// ---- typed result shapes we use ----

export interface PaneInfo {
  pane_id: string;
  workspace_id: string;
  agent_status: string;
  focused: boolean;
}
export interface PaneListResult {
  panes: PaneInfo[];
}
export interface PaneReadResult {
  read: { text: string; pane_id: string; truncated: boolean };
}

export const api = {
  paneList: (sock: string) => requestOnce<PaneListResult>(sock, "pane.list", {}),
  paneRead: (sock: string, pane_id: string, lines = 100) =>
    requestOnce<PaneReadResult>(sock, "pane.read", {
      pane_id,
      source: "detection",
      strip_ansi: true,
      lines,
    }),
  sendKeys: (sock: string, pane_id: string, keys: string[]) =>
    requestOnce(sock, "pane.send_keys", { pane_id, keys }),
  /** Set display-only sidebar tokens on a workspace (referenced as `$name` in rows). */
  workspaceReportMetadata: (
    sock: string,
    workspace_id: string,
    tokens: Record<string, string | null>,
    ttl_ms: number,
  ) =>
    requestOnce(sock, "workspace.report_metadata", {
      workspace_id,
      source: "herdr-allow-once",
      tokens,
      ttl_ms,
    }),
};
