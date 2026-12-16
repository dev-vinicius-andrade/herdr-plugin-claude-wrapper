import type { HerdrConfig } from "./config.js";
import type { SkipCode } from "./approver.js";
import { classifyRisk, withinLearnLevel, type Risk } from "./risk.js";
import { exactRule, missedKey, type MissedCause, type MissedPrompt } from "./missed.js";

/**
 * Follows prompts the watcher did not answer. A prompt left on screen long
 * enough is recorded with the reason, a risk judgement and, where one applies,
 * the exact-match rule that would let it through next time. With autoLearn on,
 * that rule is added on the spot for prompts judged harmless.
 *
 * Pure bookkeeping: the clock and every side effect are injected, so the
 * watcher wires in the real files and tests wire in arrays.
 */

/** How long a prompt must sit unanswered before it counts as missed. */
export const MISSED_MS = 3000;
const CAPTURE_LINES = 60;
const CAPTURE_CHARS = 6000;

/** What the watcher knows about a prompt it is not answering. */
export interface Unanswered {
  cause: MissedCause;
  reason: string;
  tool: string;
  argument: string;
  kind: string;
  signature: string;
  session: string;
  pane: string;
  /** Pane text the prompt was read from. */
  text: string;
}

export interface TrackerDeps {
  now: () => number;
  record: (p: Omit<MissedPrompt, "firstTs" | "lastTs" | "count">) => void;
  updateWait: (key: string, waitedMs: number) => void;
  /** Add an allow rule to the user's config; false when it could not be written. */
  learn: (rule: string) => boolean;
  log: (obj: Record<string, unknown>) => void;
}

interface Tracked {
  signature: string;
  key: string;
  since: number;
  recorded: boolean;
}

/**
 * Skips the user asked for are not "missed": an ask rule, the folder-trust
 * prompt, the master switch. Everything else maps onto a cause worth showing.
 */
export function causeOfSkip(code: SkipCode | null): MissedCause | null {
  switch (code) {
    case "unmatched":
    case "not-live":
    case "no-allow-option":
    case "deny-no-option":
    case "caret-only":
    case "no-recommended":
      return code;
    default:
      return null;
  }
}

/**
 * Text the detector made nothing of, but that reads like a selector: a
 * "Do you want to …?" question with a numbered first option right under it.
 * Used only to report it; nothing is ever sent to such a pane.
 */
export function looksLikeUnparsedPrompt(text: string): boolean {
  const tail = text.split(/\r?\n/).slice(-25).join("\n");
  return /Do you (?:want to|trust)[^\n]*\n(?:[^\n]*\n){0,3}?[ \t]*(?:[❯›»▶>][ \t]*)?1\.[ \t]+\S/i.test(tail);
}

function captureOf(text: string): string {
  const tail = text.split(/\r?\n/).slice(-CAPTURE_LINES).join("\n");
  return tail.length > CAPTURE_CHARS ? tail.slice(-CAPTURE_CHARS) : tail;
}

export class MissedTracker {
  private readonly panes = new Map<string, Tracked>();

  constructor(private readonly deps: TrackerDeps) {}

  /** A prompt is on screen in pane `k` and the watcher is not answering it. */
  unanswered(k: string, u: Unanswered, config: HerdrConfig): void {
    if (!config.analyzer) return this.forget(k);
    let t = this.panes.get(k);
    if (!t || t.signature !== u.signature) {
      this.cleared(k);
      t = { signature: u.signature, key: missedKey(u), since: this.deps.now(), recorded: false };
      this.panes.set(k, t);
    }
    if (t.recorded) return;

    const risk: Risk | null = u.tool ? classifyRisk({ tool: u.tool, argument: u.argument }) : null;
    // A rule only helps when the lack of one is what stopped the prompt.
    const suggestion = u.cause === "unmatched" ? exactRule(u.tool, u.argument) : "";
    const entry = (learned: string): Omit<MissedPrompt, "firstTs" | "lastTs" | "count"> => ({
      cause: u.cause,
      reason: u.reason,
      tool: u.tool,
      argument: u.argument,
      kind: u.kind,
      signature: u.signature,
      session: u.session,
      pane: u.pane,
      waitedMs: this.deps.now() - t.since,
      risk: risk?.level ?? null,
      riskWhy: risk?.why ?? "",
      suggestion,
      learned,
      capture: config.captureMissed ? captureOf(u.text) : "",
    });

    // autoLearn: no point making the user wait for a prompt judged harmless.
    if (suggestion && risk && withinLearnLevel(risk.level, config.autoLearn)) {
      if (this.deps.learn(suggestion)) {
        t.recorded = true;
        this.deps.record(entry(suggestion));
        this.deps.log({ event: "learned", session: u.session, pane: u.pane, rule: suggestion, risk: risk.level });
        return;
      }
    }

    if (this.deps.now() - t.since < MISSED_MS) return;
    t.recorded = true;
    this.deps.record(entry(""));
    this.deps.log({ event: "missed", session: u.session, pane: u.pane, cause: u.cause, tool: u.tool, risk: risk?.level ?? null });
  }

  /** Pane `k` no longer shows an unanswered prompt (answered, gone or replaced). */
  cleared(k: string): void {
    const t = this.panes.get(k);
    if (!t) return;
    if (t.recorded) this.deps.updateWait(t.key, this.deps.now() - t.since);
    this.panes.delete(k);
  }

  /** Drop pane `k` without touching what was recorded (pane or session closed). */
  forget(k: string): void {
    this.panes.delete(k);
  }
}
