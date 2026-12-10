import type { HerdrConfig } from "./config.js";
import type { DetectedPrompt } from "./detector.js";
import { evaluate, type Decision, type RuleSets } from "./rules.js";

export interface Resolution {
  action: "allow" | "deny" | "skip";
  /** bytes to write to the PTY, when action != skip */
  keystroke: string | null;
  decision: Decision | null;
  reason: string;
}

const SKIP = (reason: string): Resolution => ({
  action: "skip",
  keystroke: null,
  decision: null,
  reason,
});

/**
 * Decide what to do about a detected prompt. Pure: no side effects.
 */
export function resolve(
  prompt: DetectedPrompt,
  config: HerdrConfig,
  rules: RuleSets,
): Resolution {
  if (!config.autoApprove) return SKIP("autoApprove=false");
  if (!config.promptKinds.includes(prompt.kind)) {
    return SKIP(`prompt kind "${prompt.kind}" not in promptKinds`);
  }

  let decision: Decision;
  if (prompt.event) {
    decision = evaluate(prompt.event, rules) ?? config.defaultDecision;
  } else {
    if (!config.approveUnparseable) return SKIP("prompt not parseable into a tool event");
    decision = config.defaultDecision;
  }

  if (decision === "ask") return SKIP("rule says ask (leave to human)");

  if (decision === "allow") {
    if (prompt.allowOnceNum === null) return SKIP("no allow-once option detected");
    return {
      action: "allow",
      keystroke: `${prompt.allowOnceNum}\r`,
      decision,
      reason: `allow once -> option ${prompt.allowOnceNum}`,
    };
  }

  // deny
  if (prompt.denyNum === null) return SKIP("no deny option detected");
  return {
    action: "deny",
    keystroke: `${prompt.denyNum}\r`,
    decision,
    reason: `deny -> option ${prompt.denyNum}`,
  };
}
