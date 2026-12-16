/**
 * Permission rule matching, compatible with Claude Code rule syntax.
 *
 * A rule is either:
 *   - "Tool"            -> matches any use of that tool
 *   - "Tool(pattern)"   -> matches that tool when its argument matches the glob
 *
 * The glob supports `*` (any run of chars, including none). Matching is
 * case-sensitive for the pattern body; tool names compare case-insensitively.
 */

export interface ParsedRule {
  raw: string;
  tool: string;
  /** null when the rule has no (pattern) part */
  pattern: string | null;
}

export type Decision = "allow" | "deny" | "ask";

export function parseRule(raw: string): ParsedRule {
  const trimmed = raw.trim();
  const open = trimmed.indexOf("(");
  if (open === -1 || !trimmed.endsWith(")")) {
    return { raw: trimmed, tool: trimmed, pattern: null };
  }
  const tool = trimmed.slice(0, open).trim();
  const pattern = trimmed.slice(open + 1, trimmed.length - 1);
  return { raw: trimmed, tool, pattern };
}

/** Convert a glob (only `*` is special) into an anchored RegExp. */
export function globToRegExp(glob: string): RegExp {
  let out = "^";
  for (const ch of glob) {
    if (ch === "*") {
      out += "[\\s\\S]*";
    } else {
      out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  out += "$";
  return new RegExp(out);
}

/**
 * A tool-use event we are deciding on.
 * `argument` is the single string a rule pattern is tested against:
 *   - Bash / PowerShell  -> the command line
 *   - Read / Edit / Write -> the file path
 *   - others             -> best-effort stringification (may be "")
 */
export interface ToolEvent {
  tool: string;
  argument: string;
}

export function ruleMatches(rule: ParsedRule, ev: ToolEvent): boolean {
  const ruleTool = rule.tool.toLowerCase();
  const evTool = ev.tool.toLowerCase();
  // As in Claude Code, an `Edit` rule covers every file-editing tool.
  const sameTool = ruleTool === evTool || (ruleTool === "edit" && evTool === "write");
  if (!sameTool) return false;
  if (rule.pattern === null) return true;
  return globToRegExp(rule.pattern).test(ev.argument);
}

export interface RuleSets {
  allow: string[];
  deny: string[];
  ask: string[];
}

/**
 * Evaluate an event against rule sets.
 * Precedence mirrors Claude Code: deny > ask > allow, else undecided.
 * Returns the matching decision, or null when no rule matched.
 */
export function evaluate(ev: ToolEvent, sets: RuleSets): Decision | null {
  const match = (list: string[]) =>
    list.map(parseRule).some((r) => ruleMatches(r, ev));
  if (match(sets.deny)) return "deny";
  if (match(sets.ask)) return "ask";
  if (match(sets.allow)) return "allow";
  return null;
}
