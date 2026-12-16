import type { PromptKind } from "./config.js";
import type { ToolEvent } from "./rules.js";

// eslint-disable-next-line no-control-regex
const ANSI = /[\u001B\u009B][[\]()#;?]*(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007|(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~])/g;

export function stripAnsi(s: string): string {
  return s.replace(ANSI, "");
}

/** Runs of box-drawing / dash characters the TUI uses as separators. */
const DASHRUN = /(?:[─-╿]|-){4,}/g;

export interface PromptOption {
  num: number;
  text: string;
}

export interface DetectedPrompt {
  kind: PromptKind;
  event: ToolEvent | null;
  /** stable-ish fingerprint used to avoid answering the same prompt twice */
  signature: string;
  options: PromptOption[];
  /** option number that means "allow once" (Yes, this time only) */
  allowOnceNum: number | null;
  /** option number that means "no / reject" */
  denyNum: number | null;
  /**
   * The option the TUI marks as the default / recommended choice: the `❯` caret
   * (which collapses to `>` against the question on ANSI strip), or a literal
   * `(recommended)` / `(default)` tag. null when nothing is marked — the signal
   * the watcher uses to decline to guess.
   */
  recommendedNum: number | null;
  /**
   * How `recommendedNum` was found. "tag" == an explicit `(recommended)` /
   * `(default)` label, a real recommendation. "caret" == only the selection
   * cursor sits there, which every selector shows on its first option and so
   * says nothing about which option is advisable.
   */
  recommendedSource: "tag" | "caret" | null;
  /**
   * True when the prompt is the last thing in the buffer: after the question
   * only option lines, their wrapped text, separators and key hints follow. A
   * prompt that merely appears in scrolled or quoted text (a `cat` of a log, a
   * README, a transcript) is followed by something else, typically the shell
   * prompt, and must never be answered.
   */
  live: boolean;
}

const QUESTION = /Do you (?:want to|trust)/i;
/** A caret-marked numbered option: strong "interactive selector" signal. */
const SELECTOR = /[❯›»▶]\s*\d+\.\s/;
// Trailing hint strip for the last option.
const HINT = /\s{2,}|·|•|\btab to\b|\besc to\b|\bctrl\+x\b|[\r\n;]/i;

/**
 * Parse numbered Yes/No options. Robust to the TUI collapsing every option onto
 * a single line (cursor-positioned rendering loses the newlines on ANSI strip),
 * so we anchor on `N. Yes` / `N. No` and slice between consecutive anchors.
 */
function parseOptions(tail: string): PromptOption[] {
  const anchors = [...tail.matchAll(/(\d+)\.\s+(Yes|No)\b/gi)];
  const opts: PromptOption[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]!;
    const start = a.index ?? 0;
    const end = i + 1 < anchors.length ? anchors[i + 1]!.index ?? tail.length : tail.length;
    let seg = tail.slice(start, end);
    seg = seg.replace(/^\s*\d+\.\s+/, ""); // drop the "N. "
    const cut = seg.search(HINT);
    if (cut >= 0) seg = seg.slice(0, cut);
    const text = seg.replace(/\s+/g, " ").trim();
    const num = Number(a[1]);
    if (!opts.some((o) => o.num === num)) opts.push({ num, text });
  }
  return opts;
}

function pickAllowOnce(opts: PromptOption[]): number | null {
  const once = opts.find(
    (o) =>
      /^yes\b/i.test(o.text) &&
      !/ask again|allow all|for the rest|this session|always|auto[- ]?accept/i.test(o.text),
  );
  if (once) return once.num;
  const anyYes = opts.find((o) => /^yes\b/i.test(o.text));
  return anyYes ? anyYes.num : null;
}

function pickDeny(opts: PromptOption[]): number | null {
  const no = opts.find((o) => /^no\b/i.test(o.text));
  return no ? no.num : null;
}

/**
 * The option the TUI pre-selects / recommends. The `❯` caret sits on the default
 * option's line; when the render collapses it lands as `>` right before the
 * number (e.g. `…proceed?> 1. Yes`). Also honour a literal `(recommended)` /
 * `(default)` tag some TUIs print. null == nothing marked.
 */
function pickRecommended(t: string): { num: number | null; source: "tag" | "caret" | null } {
  // An explicit label is a real recommendation, so it wins over the cursor. The
  // tempered dot keeps the match inside one option when options share a line.
  const tagged = t.match(/(\d+)\.\s(?:(?!\s\d+\.\s)[^\n])*?\((?:recommended|default)\)/i);
  if (tagged) return { num: Number(tagged[1]), source: "tag" };
  const caret = t.match(/(?:[❯›»▶]|(?:^|[\s?])>)\s*(\d+)\.\s/m);
  if (caret) return { num: Number(caret[1]), source: "caret" };
  return { num: null, source: null };
}

/** A numbered option line, optionally carrying the selection caret. */
const OPTION_LINE = /^\s*(?:[>❯›»▶]\s*)?\d+\.\s+\S/;
/** Key hints a TUI prints under a selector ("Esc to cancel · Tab to amend"). */
const FOOTER = /\besc\b|\btab\b|\benter\b|ctrl\+|shift\+|[↑↓]|\bto (?:cancel|select|navigate|amend|confirm)\b/i;

/** A separator rule: a run of box-drawing / dash characters and nothing else. */
const RULE_LINE = /^\s*(?:[─-╿]|-){4,}\s*$/;
/**
 * The hint line that closes a selector ("Esc to cancel · Tab to amend"). Unlike
 * FOOTER this must not match option text such as "No, and tell Claude … (esc)".
 */
const TERMINATOR = /\besc to (?:cancel|exit|go back|close)\b|\benter to (?:select|confirm)\b|\btab to amend\b/i;

/** Unexplained lines tolerated between the options and the closing hint. */
const MAX_FOREIGN_LINES = 4;

/**
 * Is the prompt still the selector waiting for input, rather than prompt text
 * that scrolled by or was printed by something else?
 *
 * Walk the lines after the last question (or caret selector). Options, their
 * indented wrapped text and hint lines belong to the prompt. The prompt ends at
 * its closing hint line or at a separator rule; whatever the TUI draws below
 * that (status line, background-agent list, input box) is not our business and
 * must not count against it. Only a foreign line BEFORE that end, typically a
 * shell prompt right under the options, marks the text as stale.
 *
 * Deliberately lenient: a false "stale" blocks every real prompt, a false
 * "live" only matters when a pane prints a complete prompt, hint line included.
 */
function isLive(t: string): boolean {
  let start = -1;
  for (const m of t.matchAll(new RegExp(QUESTION.source, "gi"))) start = m.index ?? start;
  if (start < 0) {
    for (const m of t.matchAll(new RegExp(SELECTOR.source, "g"))) start = m.index ?? start;
  }
  if (start < 0) return true; // matched via a user-supplied pattern: no anchor to judge by
  const lines = t.slice(start).split(/\r?\n/);
  // Collapsed render: question, options and the closing hint share one line.
  if (TERMINATOR.test(lines[0] ?? "")) return true;
  // Lines the prompt does not explain are tolerated for a few rows: Claude puts
  // notes of its own between the options and the closing hint ("↑ 32 more
  // lines", and whatever a later version adds). They only count as stale text
  // when no closing hint or rule follows them.
  let foreign = 0;
  for (const raw of lines.slice(1)) {
    const line = raw.replace(/^\s*[│|]/, "").replace(/[│|]\s*$/, "");
    if (!line.trim()) continue;
    if (RULE_LINE.test(line) || TERMINATOR.test(line)) return true;
    if (foreign === 0 && (OPTION_LINE.test(line) || /^\s{2,}\S/.test(line) || FOOTER.test(line))) continue;
    if (++foreign > MAX_FOREIGN_LINES) return false;
  }
  return foreign === 0;
}

function normalizeTool(raw: string): string {
  if (/powershell/i.test(raw)) return "PowerShell";
  if (/zsh|sh|shell/i.test(raw) && !/bash/i.test(raw)) return "Bash";
  return "Bash";
}

/**
 * Command of a tool prompt, "" if none. The box is laid out as
 *
 *   <header / description> ╌╌╌ <command> ╌╌╌ <note>
 *
 * so the command is what sits BETWEEN the last two dash-runs. What follows the
 * last one is a note Claude adds ("This command requires approval", "Compound
 * command contains cd …"), never the command: rules must not be matched against
 * it. With a single dash-run there is no note and the command is what follows.
 */
function extractCommand(region: string): string {
  const clean = (x: string) =>
    x
      .replace(/^[ \t]*│[ \t]?/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  const segs = region.split(DASHRUN).map(clean);
  if (segs.length >= 3) {
    const between = segs[segs.length - 2]!;
    if (between) return between;
  }
  const parts = segs.filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : "";
}

const EDIT_WORDING = /make this edit|apply this (?:edit|change)/i;
const WRITE_WORDING = /want to (?:create|overwrite|write)\b/i;
/**
 * "Edit file" / "Create file" / "Overwrite file" / "Write file" opening a line
 * (box chars aside). Group 1 is the verb, group 2 the rest of the line. A diff
 * line cannot match: it starts with a line number.
 */
const FILE_HEADER = /^[\s│|─-╿-]*(Edit|Update|Create|Overwrite|Write) file\b([^\r\n]*)/gim;
/** "Read file" on a line of its own (box chars aside). */
const READ_HEADER = /^[\s│|─-╿-]*Read file[\s│|─-╿-]*$/gim;

/** Last match of a global regex in `s`, null when none. */
function lastMatch(s: string, re: RegExp): RegExpMatchArray | null {
  let last: RegExpMatchArray | null = null;
  for (const m of s.matchAll(re)) last = m;
  return last;
}

/**
 * File of an edit / write prompt. The box is laid out as
 *
 *   Overwrite file · from the <name> agent
 *   path\to\file.ext
 *   ╌╌╌ <diff> ╌╌╌
 *   Do you want to overwrite file.ext?
 *
 * so the path is the rest of the header line, or else the line right under it.
 * It is never searched for in the diff, which is file content and full of
 * dotted names. Without a header (scrolled out, or the diff is open in the IDE)
 * the line above the question is used when it is the path of the file the
 * question names, else that file name alone.
 */
function extractFilePath(region: string, header: RegExpMatchArray | null, fromQuestion: string): string {
  const tidy = (x: string) => x.replace(/[│|]/g, " ").replace(/\s+/g, " ").trim();
  if (header) {
    // "· from the savvy-careful agent" and the like are not part of the path.
    const sameLine = tidy((header[2] ?? "").replace(/[·•].*$/, ""));
    if (sameLine) return sameLine;
    const below = region.slice((header.index ?? 0) + header[0].length).split(/\r?\n/).slice(1);
    for (const raw of below) {
      if (RULE_LINE.test(raw)) break; // reached the diff: no path line
      const line = tidy(raw);
      if (line) return line;
    }
  }
  const asked = fromQuestion.match(
    /Do you want to (?:make this edit to|apply this (?:edit|change) to|create|overwrite|write(?: to)?)\s+([^\r\n?]+)\?/i,
  );
  const name = asked ? tidy(asked[1] ?? "") : "";
  if (!name) return "";
  // No "… file" header: either it scrolled out, or the diff is shown in the IDE
  // ("Opened changes in Visual Studio Code") and the box is just the path line
  // above the question. Take that line when it really is this file's path.
  const above = region.split(/\r?\n/).map(tidy).filter((l) => l && !RULE_LINE.test(l));
  const last = above[above.length - 1] ?? "";
  // A diff row starts with its line number; that is content, never the path.
  const isPathOfName =
    !/^\d+\s/.test(last) &&
    last.endsWith(name) &&
    /[\\/]$/.test(last.slice(0, last.length - name.length));
  return isPathOfName ? last : name;
}

/** Index of the last match of a global regex in `s`, -1 when none. */
function lastIndex(s: string, re: RegExp): number {
  let at = -1;
  for (const m of s.matchAll(re)) at = m.index ?? at;
  return at;
}

/**
 * Path of a read prompt, from the text starting at its header: the `Read(path)`
 * call when shown, else the first line after "Read file" that is not a separator.
 */
function extractReadPath(fromHeader: string): string {
  const call = fromHeader.match(/\bRead\(([^)\r\n]+)\)/);
  if (call) return (call[1] ?? "").trim();
  const rest = fromHeader.replace(/^[^\r\n]*Read file/, "");
  for (const raw of rest.split(/\r?\n/)) {
    const line = raw.replace(DASHRUN, " ").replace(/[│|]/g, " ").trim();
    if (line) return line;
  }
  return "";
}

/**
 * Classify by the QUESTION wording (header-independent — the box header often
 * scrolls out of the tail window) and best-effort extract the tool + argument.
 */
function classify(tail: string): { kind: PromptKind; event: ToolEvent | null } {
  // Anchor on the LAST question: an older or quoted prompt may sit further up.
  // Everything before it is searched for headers, on purpose: a command header
  // anywhere above makes this a command (see below), which errs toward asking.
  const qIdx = lastIndex(tail, new RegExp(QUESTION.source, "gi"));
  const region = qIdx > 0 ? tail.slice(0, qIdx) : tail;
  const qText = qIdx >= 0 ? tail.slice(qIdx, qIdx + 80) : "";
  const afterQ = qIdx >= 0 ? tail.slice(qIdx) : "";

  const editEvent = (): { kind: PromptKind; event: ToolEvent } => {
    const header = lastMatch(region, FILE_HEADER);
    const verb = (header?.[1] ?? "").toLowerCase();
    // Creating / overwriting a whole file is the Write tool. `Edit` rules still
    // cover it (see ruleMatches), as they do in Claude Code.
    const isWrite =
      WRITE_WORDING.test(qText) || (!EDIT_WORDING.test(qText) && verb !== "" && verb !== "edit" && verb !== "update");
    const argument = extractFilePath(region, header, qIdx >= 0 ? tail.slice(qIdx) : "");
    return { kind: "edit", event: { tool: isWrite ? "Write" : "Edit", argument } };
  };

  // Edit / write, by the question the TUI itself words. The diff above it is
  // file content and may say anything, so this is checked before any header.
  if (EDIT_WORDING.test(qText) || WRITE_WORDING.test(qText)) return editEvent();

  // Folder-trust prompt — never auto-answerable as a tool.
  if (/trust (?:the files|this folder)/i.test(qText) || /trust the files in this folder/i.test(region)) {
    return { kind: "trust", event: null };
  }

  // "Do you want to proceed?" == tool/command confirmation.
  const toolM = region.match(/\b(Bash|PowerShell|Shell|Zsh)\b\s*command/i);

  // From here on headers decide, and a command header always wins: a command
  // can print any text, including a line that looks like another tool's header,
  // and must never be taken for a file edit or read.
  if (!toolM) {
    if (lastIndex(region, FILE_HEADER) >= 0) return editEvent();

    // File read: its header on a line of its own, plus the "allow reading from
    // … during this session" option only the read prompt offers.
    const readAt = lastIndex(region, READ_HEADER);
    if (readAt >= 0 && /\ballow reading\b/i.test(afterQ)) {
      return { kind: "tool", event: { tool: "Read", argument: extractReadPath(region.slice(readAt)) } };
    }
  }

  if (qIdx >= 0 || toolM) {
    const tool = toolM ? normalizeTool(toolM[1] ?? "") : "Bash";
    return { kind: "tool", event: { tool, argument: extractCommand(region) } };
  }

  // Detected via a bare caret selector (no recognised question/tool wording):
  // some other multi-choice prompt. Don't fabricate a tool event — leave it for
  // the opt-in "accept recommended" path, which needs no rule match.
  return { kind: "other", event: null };
}

export class PromptDetector {
  private tail = "";
  private readonly max: number;
  private readonly extra: RegExp[];

  constructor(opts: { maxTail?: number; extraPatterns?: string[] } = {}) {
    this.max = opts.maxTail ?? 8000;
    this.extra = (opts.extraPatterns ?? []).map((p) => new RegExp(p, "i"));
  }

  feed(chunk: string): DetectedPrompt | null {
    this.tail = (this.tail + stripAnsi(chunk)).slice(-this.max);
    return this.inspect();
  }

  snapshot(): string {
    return this.tail;
  }

  private inspect(): DetectedPrompt | null {
    const t = this.tail;
    const looksLikePrompt = QUESTION.test(t) || SELECTOR.test(t) || this.extra.some((r) => r.test(t));
    if (!looksLikePrompt) return null;

    const options = parseOptions(t);
    const allowOnceNum = pickAllowOnce(options);
    const denyNum = pickDeny(options);
    const { num: recommendedNum, source: recommendedSource } = pickRecommended(t);
    // Need at least one actionable option: a Yes/No to auto-answer, or a marked
    // default for the opt-in "accept recommended" path. Otherwise it's not a
    // prompt we can act on.
    if (allowOnceNum === null && denyNum === null && recommendedNum === null) return null;

    const { kind, event } = classify(t);

    // Signature is built only from stable parts (question wording, parsed
    // options, extracted argument) — NOT raw trailing text, which can grow while
    // a box lingers on screen and would otherwise cause repeat answers.
    const qMatch = t.match(QUESTION);
    const question = qMatch ? qMatch[0] : "";
    const optSig = options.map((o) => `${o.num}:${o.text}`).join("|");
    const signature = (
      question + "##" + optSig + "##r" + (recommendedNum ?? "") + "##" + (event?.argument ?? "")
    )
      .replace(/\s+/g, " ")
      .trim();

    return {
      kind,
      event,
      signature,
      options,
      allowOnceNum,
      denyNum,
      recommendedNum,
      recommendedSource,
      live: isLive(t),
    };
  }
}
