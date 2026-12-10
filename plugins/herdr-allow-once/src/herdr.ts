import * as net from "node:net";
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

export function resolveSocketPath(override?: string | null): string {
  if (override) return override;
  if (process.env.HERDR_SOCKET_PATH) return process.env.HERDR_SOCKET_PATH;
  const name = process.env.HERDR_SESSION;
  if (process.platform === "win32") {
    const base = join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "herdr");
    return name ? join(base, "sessions", name, "herdr.sock") : join(base, "herdr.sock");
  }
  const base = join(homedir(), ".config", "herdr");
  return name ? join(base, "sessions", name, "herdr.sock") : join(base, "herdr.sock");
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
