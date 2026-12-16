import type { HerdrConfig } from "./config.js";
import type { DetectedPrompt } from "./detector.js";
import { evaluate, type Decision, type RuleSets } from "./rules.js";

export interface Resolution {
  action: "allow" | "deny" | "skip";
  /** the option number to send, when action != skip */
  optionNum: number | null;
  /** bytes to write to the PTY, when action != skip */
  keystroke: string | null;
  decision: Decision | null;
  reason: string;
}

const SKIP = (reason: string): Resolution => ({
  action: "skip",
  optionNum: null,
  keystroke: null,
  decision: null,
  reason,
});

const send = (
  action: "allow" | "deny",
  optionNum: number,
  decision: Decision | null,
  reason: string,
): Resolution => ({ action, optionNum, keystroke: `${optionNum}\r`, decision, reason });

/**
 * Decide what to do about a detected prompt. Pure: no side effects.
 *
 * Order:
 *   1. folder-trust prompts are never auto-answered;
 *   2. a deny/ask rule (when the prompt parses into a tool event) always wins;
 *   3. the Yes/No permission path auto-answers "allow once" per defaultDecision;
 *   4. opt-in fallback, multi-choice (non Yes/No) prompts only: accept the option
 *      labelled recommended/default (or, with acceptCaretDefault, the one under
 *      the cursor) — otherwise skip and leave it to the human.
 *
 * Before all of that, a prompt that is not the last thing in the pane is skipped.
 */
export function resolve(
  prompt: DetectedPrompt,
  config: HerdrConfig,
  rules: RuleSets,
): Resolution {
  if (!config.autoApprove) return SKIP("autoApprove=false");
  if (config.requireLivePrompt && !prompt.live) {
    return SKIP("prompt text is not the last thing in the pane (stale or quoted); left to human");
  }
  if (prompt.kind === "trust") return SKIP("folder-trust: left to human");

  // Rule decision, only when the prompt parsed into a tool event.
  const decision: Decision | null = prompt.event ? evaluate(prompt.event, rules) : null;

  if (decision === "deny") {
    if (prompt.denyNum === null) return SKIP("deny, but no 'No' option detected");
    return send("deny", prompt.denyNum, decision, `deny -> option ${prompt.denyNum}`);
  }
  if (decision === "ask") return SKIP("rule says ask (leave to human)");

  // --- Yes/No permission path (unchanged behaviour) ---
  const kindEnabled = config.promptKinds.includes(prompt.kind);
  const unmatchedAllow =
    decision === null &&
    config.defaultDecision === "allow" &&
    (prompt.event !== null || config.approveUnparseable);
  // Lowest precedence: tools allowed by default even in whitelist mode. Reached
  // only when no deny / ask / allow rule matched.
  const defaultAllowed =
    decision === null &&
    prompt.event !== null &&
    evaluate(prompt.event, { allow: config.defaultAllow ?? [], deny: [], ask: [] }) === "allow";
  const allow = decision === "allow" || unmatchedAllow || defaultAllowed;

  if (kindEnabled && allow && prompt.allowOnceNum !== null) {
    const why = defaultAllowed && !unmatchedAllow ? "allow once (defaultAllow)" : "allow once";
    return send("allow", prompt.allowOnceNum, decision ?? "allow", `${why} -> option ${prompt.allowOnceNum}`);
  }

  // --- opt-in: accept the recommended/default option ---
  // Never for a Yes/No permission prompt: there the caret always sits on "Yes",
  // so this path would approve every command the rules deliberately left to the
  // human (whitelist mode, a disabled prompt kind).
  const isYesNo = prompt.allowOnceNum !== null || prompt.denyNum !== null;
  if (config.acceptRecommended && !isYesNo && prompt.recommendedNum !== null) {
    if (prompt.recommendedSource !== "tag" && !config.acceptCaretDefault) {
      return SKIP("option is marked only by the cursor, not as recommended; left to human");
    }
    return send(
      "allow",
      prompt.recommendedNum,
      decision ?? config.defaultDecision,
      `accept recommended -> option ${prompt.recommendedNum}`,
    );
  }

  if (allow && prompt.allowOnceNum === null) return SKIP("allow, but no allow-once option detected");
  return SKIP(
    config.acceptRecommended
      ? "no option marked recommended; left to human"
      : "no rule matched; left to human",
  );
}
