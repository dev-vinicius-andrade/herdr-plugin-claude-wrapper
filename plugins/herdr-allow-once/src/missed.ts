import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./state.js";
import type { RiskLevel } from "./risk.js";

/**
 * Prompts the watcher saw but did not answer, kept so the panel can say why and
 * offer a rule. Written by the watcher, read and edited (dismiss / clear) by the
 * panel. De-duplicated by tool+argument (or signature), newest first, capped.
 * Local to the plugin's state directory; nothing here leaves the machine.
 */

/** Why it was not answered. Mirrors approver's SkipCode, plus watcher-side causes. */
export type MissedCause =
  | "unmatched" // no rule matched and the default is not allow: a rule would fix it
  | "not-live" // judged stale text: detection problem
  | "no-allow-option" // would allow, but no allow-once option was parsed: detection problem
  | "deny-no-option" // deny rule matched, no "No" option parsed: detection problem
  | "caret-only" // multi-choice, only the cursor marks an option
  | "no-recommended" // multi-choice, nothing marked
  | "gave-up" // answered repeatedly, prompt never went away
  | "send-error" // sending keys failed
  | "undetected"; // looks like a prompt, detector made nothing of it

export interface MissedPrompt {
  cause: MissedCause;
  /** Human sentence for the panel. */
  reason: string;
  /** "" when there is no tool event (multi-choice, undetected). */
  tool: string;
  argument: string;
  kind: string;
  signature: string;
  session: string;
  pane: string;
  firstTs: string;
  lastTs: string;
  count: number;
  /** Longest it was seen waiting, ms. */
  waitedMs: number;
  risk: RiskLevel | null;
  riskWhy: string;
  /** Exact-match allow rule the analyzer would add, "" when none applies. */
  suggestion: string;
  /** Rule the analyzer added by itself (autoLearn), "" when it did not. */
  learned: string;
  /** Tail of the pane text when captureMissed is on, else "". */
  capture: string;
}

export const MAX_MISSED = 30;
const file = (dir = stateDir()) => join(dir, "missed-prompts.json");

export function missedKey(p: Pick<MissedPrompt, "tool" | "argument" | "signature">): string {
  return p.tool ? `${p.tool}\u0000${p.argument}` : `sig:${p.signature}`;
}

export function readMissed(dir = stateDir()): MissedPrompt[] {
  const f = file(dir);
  if (!existsSync(f)) return [];
  try {
    const j = JSON.parse(readFileSync(f, "utf8")) as unknown;
    return Array.isArray(j) ? (j as MissedPrompt[]) : [];
  } catch {
    return [];
  }
}

function write(list: MissedPrompt[], dir: string): void {
  try {
    writeFileSync(file(dir), JSON.stringify(list.slice(0, MAX_MISSED)));
  } catch {
    /* best effort */
  }
}

/**
 * Record a missed prompt, or bump the existing entry for the same tool+argument.
 * `count` goes up once per call; the longest wait and the newest capture win.
 */
export function recordMissed(
  p: Omit<MissedPrompt, "firstTs" | "lastTs" | "count">,
  dir = stateDir(),
): void {
  const list = readMissed(dir);
  const key = missedKey(p);
  const now = new Date().toISOString();
  const idx = list.findIndex((e) => missedKey(e) === key);
  let entry: MissedPrompt;
  if (idx >= 0) {
    const prev = list[idx]!;
    entry = {
      ...prev,
      ...p,
      firstTs: prev.firstTs,
      lastTs: now,
      count: prev.count + 1,
      waitedMs: Math.max(prev.waitedMs, p.waitedMs),
      learned: p.learned || prev.learned,
      capture: p.capture || prev.capture,
    };
    list.splice(idx, 1);
  } else {
    entry = { ...p, firstTs: now, lastTs: now, count: 1 };
  }
  list.unshift(entry);
  write(list, dir);
}

/** Update how long an already recorded prompt ended up waiting. No-op when absent. */
export function updateMissedWait(key: string, waitedMs: number, dir = stateDir()): void {
  const list = readMissed(dir);
  const e = list.find((x) => missedKey(x) === key);
  if (!e || waitedMs <= e.waitedMs) return;
  e.waitedMs = waitedMs;
  write(list, dir);
}

/** Remove one entry (panel: dismiss). Returns whether it existed. */
export function dismissMissed(key: string, dir = stateDir()): boolean {
  const list = readMissed(dir);
  const next = list.filter((x) => missedKey(x) !== key);
  if (next.length === list.length) return false;
  write(next, dir);
  return true;
}

export function clearMissed(dir = stateDir()): void {
  write([], dir);
}

/**
 * The only rule the analyzer proposes or adds by itself: the exact command or
 * path, no wildcard. Returns "" when an exact rule cannot be written safely:
 * the rule syntax treats `*` as a wildcard, so text containing one would match
 * more than itself, and a multi-line command cannot be a single rule.
 */
export function exactRule(tool: string, argument: string): string {
  const arg = argument.trim();
  if (!tool || !arg) return "";
  if (/[*\r\n]/.test(arg)) return "";
  return `${tool}(${arg})`;
}
