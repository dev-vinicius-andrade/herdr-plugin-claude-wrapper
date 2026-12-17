import { isSpaceEnabled, isGloballyEnabled, spaceKey, readRuntime } from "./state.js";

/**
 * A live status pane (herdr plugin pane entrypoint). Redraws every second:
 * a coloured border — green when ON, red when OFF — the watcher's health, the
 * number answered, and the most recent decisions. Runs until the pane closes.
 *
 * The ON/OFF state shown is THIS pane's own space (herdr gives the pane its
 * HERDR_SESSION + HERDR_WORKSPACE_ID), since pausing is per space now.
 */

const PANEL_SESSION = process.env.HERDR_SESSION;
const PANEL_WS = process.env.HERDR_WORKSPACE_ID;
function spaceOn(): boolean {
  if (PANEL_SESSION && PANEL_WS) return isSpaceEnabled(spaceKey(PANEL_SESSION, PANEL_WS));
  return isGloballyEnabled();
}

const ESC = "\x1b[";
const reset = `${ESC}0m`;
const bold = `${ESC}1m`;
const dim = `${ESC}2m`;
const green = `${ESC}32m`;
const red = `${ESC}31m`;
const yellow = `${ESC}33m`;
const cyan = `${ESC}36m`;

function clear(): void {
  process.stdout.write(`${ESC}2J${ESC}H${ESC}?25l`); // clear, home, hide cursor
}

function visLen(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, "").length;
}
function pad(s: string, w: number): string {
  const gap = Math.max(0, w - visLen(s));
  return s + " ".repeat(gap);
}

function draw(): void {
  const cols = Math.min(process.stdout.columns ?? 72, 80);
  const w = Math.max(40, cols) - 2; // inner width
  const on = spaceOn();
  const rt = readRuntime();
  const fresh = rt ? Date.now() - rt.lastPollTs < 3000 : false;
  const bc = on ? green : red; // border colour

  const H = "─".repeat(w);
  const lines: string[] = [];
  const row = (s: string) => lines.push(`${bc}│${reset}${pad(s, w)}${bc}│${reset}`);

  lines.push(`${bc}┌${H}┐${reset}`);
  row(`${bold} herdr-allow-once${reset}`);
  lines.push(`${bc}├${H}┤${reset}`);
  row("");
  const badge = on ? `${green}${bold} ● ON  ${reset}` : `${red}${bold} ● OFF ${reset}`;
  const health = !rt
    ? `${dim}watcher: not started${reset}`
    : fresh
      ? `${green}watcher: running${reset} ${dim}(pid ${rt.pid})${reset}`
      : `${yellow}watcher: stale/stopped${reset}`;
  row(`  ${badge}   ${health}`);
  if (rt) {
    const age = Math.round((Date.now() - rt.lastPollTs) / 1000);
    // This space's own count (falls back to the grand total with no space context).
    const here =
      PANEL_SESSION && PANEL_WS ? rt.answeredBySpace?.[spaceKey(PANEL_SESSION, PANEL_WS)] ?? 0 : rt.answered;
    const scope = PANEL_SESSION && PANEL_WS ? "this space" : "total";
    row(`  ${dim}answered (${scope}): ${here}   all: ${rt.answered}   last poll: ${age}s ago   server: ${rt.serverUp ? "up" : "down"}${reset}`);
  }
  row("");
  lines.push(`${bc}├${H}┤${reset}`);
  row(`${cyan} recent decisions${reset}`);
  const recent = rt?.recent ?? [];
  if (recent.length === 0) {
    row(`${dim}   (none yet — trigger a prompt in a Claude pane)${reset}`);
  } else {
    for (const d of recent.slice(-8)) {
      const t = d.ts.slice(11, 19);
      const mark = d.action === "allow" ? `${green}✓${reset}` : d.action === "deny" ? `${red}✗${reset}` : `${yellow}•${reset}`;
      const prefixLen = 2 + t.length + 1 + 1 + 1 + d.pane.length + 2; // "  HH:MM:SS X pane  "
      const detail = d.detail.length > w - prefixLen ? d.detail.slice(0, Math.max(0, w - prefixLen - 1)) + "…" : d.detail;
      row(`  ${dim}${t}${reset} ${mark} ${d.pane}  ${detail}`);
    }
  }
  row("");
  lines.push(`${bc}└${H}┘${reset}`);
  lines.push(`${dim} toggle: action invoke ...herdr-allow-once.toggle${reset}`);

  clear();
  process.stdout.write(lines.join("\r\n") + "\r\n");
}

function shutdown(): void {
  process.stdout.write(`${ESC}?25h${reset}\r\n`); // show cursor
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

draw();
setInterval(draw, 1000);
