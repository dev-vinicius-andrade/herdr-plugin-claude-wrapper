/**
 * Turn a seen prompt (tool + argument) into a short list of rule patterns at
 * increasing breadth, so the user picks a rule instead of writing a glob.
 *
 * The rule syntax is the one rules.ts understands: "Tool" or "Tool(glob)", with
 * `*` as the only wildcard. Candidates are ordered narrowest-first (exact match)
 * to widest (the whole tool); `suggested` points at a sensible middle default.
 */

export interface Candidate {
  /** The rule string, e.g. `Bash(git push *)`. */
  rule: string;
  /** Human label for the menu, e.g. "any `git push` command". */
  label: string;
}

export interface CandidateList {
  candidates: Candidate[];
  /** Index into `candidates` to highlight as the default pick. */
  suggested: number;
}

const SHELL = /^(bash|powershell|pwsh|shell|zsh|sh)$/i;
const PATHY = /^(edit|write|read|notebookedit|multiedit)$/i;

/** First `n` whitespace tokens of a command line. */
function tokens(arg: string): string[] {
  return arg.trim().split(/\s+/).filter(Boolean);
}

/** A token that reads like a subcommand (verb), not a flag or a path/value. */
function isSubcommand(tok: string | undefined): tok is string {
  return !!tok && !tok.startsWith("-") && !/[\/\\.=]/.test(tok) && /^[a-z][\w-]*$/i.test(tok);
}

function pushUnique(out: Candidate[], c: Candidate): void {
  if (!out.some((e) => e.rule === c.rule)) out.push(c);
}

/**
 * Build candidate rules for a tool + argument. Returns an empty list when there
 * is no tool (a prompt that didn't parse into a tool event can't be ruled).
 */
export function candidatesFor(tool: string, argument: string): CandidateList {
  const out: Candidate[] = [];
  if (!tool) return { candidates: out, suggested: 0 };

  const arg = argument.trim();

  if (SHELL.test(tool)) {
    const t = tokens(arg);
    const prog = t[0];
    const sub = t[1];
    if (arg) pushUnique(out, { rule: `${tool}(${arg})`, label: "only this exact command" });
    if (prog && isSubcommand(sub)) {
      pushUnique(out, { rule: `${tool}(${prog} ${sub} *)`, label: `any \`${prog} ${sub}\` command` });
    }
    if (prog) pushUnique(out, { rule: `${tool}(${prog} *)`, label: `any \`${prog}\` command` });
    pushUnique(out, { rule: tool, label: `any ${tool} command` });
  } else if (PATHY.test(tool)) {
    if (arg) pushUnique(out, { rule: `${tool}(${arg})`, label: "only this exact file" });
    const ext = arg.match(/\.([A-Za-z0-9]+)$/);
    if (ext) pushUnique(out, { rule: `${tool}(*.${ext[1]})`, label: `any \`*.${ext[1]}\` file` });
    const slash = Math.max(arg.lastIndexOf("/"), arg.lastIndexOf("\\"));
    if (slash > 0) {
      const sep = arg[slash];
      pushUnique(out, { rule: `${tool}(${arg.slice(0, slash)}${sep}*)`, label: `any file in \`${arg.slice(0, slash)}${sep}\`` });
    }
    pushUnique(out, { rule: tool, label: `any ${tool}` });
  } else {
    // Unknown tool: argument is best-effort; offer exact + tool-wide only.
    if (arg) pushUnique(out, { rule: `${tool}(${arg})`, label: "only this exact match" });
    pushUnique(out, { rule: tool, label: `any ${tool}` });
  }

  // Suggest the first broadened option (index 1) when there is one, else exact.
  const suggested = out.length > 1 ? 1 : 0;
  return { candidates: out, suggested };
}
