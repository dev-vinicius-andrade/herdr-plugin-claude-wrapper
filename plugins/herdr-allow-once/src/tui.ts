import * as readline from "node:readline";
import { spawnSync } from "node:child_process";
import { configFilePath, loadConfig } from "./config.js";
import { candidatesFor, type Candidate } from "./candidates.js";
import { addRule, removeRule, ownRules, setFlag, type RuleList } from "./configwrite.js";
import { parseRule, ruleMatches, evaluate, type ToolEvent } from "./rules.js";
import {
  readSeenPrompts,
  isSpaceEnabled,
  isGloballyEnabled,
  setSpaceEnabled,
  setGloballyEnabled,
  spaceKey,
  type SeenPrompt,
} from "./state.js";
import { readMissed, dismissMissed, clearMissed, missedKey, type MissedPrompt, type MissedCause } from "./missed.js";

/**
 * Interactive config panel (the `config` pane entrypoint). The whole point is
 * that the user never hand-writes a pattern: it lists the prompts the watcher
 * actually saw and turns any of them into an allow/deny/ask rule with a couple
 * of keystrokes, picking the breadth from a generated menu. A custom builder
 * covers rules for things not yet seen. All edits write config.json, which the
 * watcher hot-reloads — no restart.
 */

const ESC = "\x1b[";
const reset = `${ESC}0m`;
const bold = `${ESC}1m`;
const dim = `${ESC}2m`;
const green = `${ESC}32m`;
const red = `${ESC}31m`;
const yellow = `${ESC}33m`;
const cyan = `${ESC}36m`;
const inv = `${ESC}7m`;

const SESSION = process.env.HERDR_SESSION;
const WS = process.env.HERDR_WORKSPACE_ID;

const path = configFilePath();

type Screen =
  | "menu" | "recent" | "decide" | "breadth" | "rules" | "addtool" | "adddecision" | "addpattern"
  | "missed" | "misseddetail" | "capture";

interface UIState {
  screen: Screen;
  cursor: number;
  toast: string;
  // transient selections while building a rule
  prompt: SeenPrompt | null;
  list: RuleList; // chosen disposition for allow/deny/ask flows
  cands: Candidate[];
  tool: string; // custom builder
  input: string; // text buffer for addpattern
  // Flattened rules view for the rules screen (rebuilt each render).
  flat: Array<{ list: RuleList; rule: string; own: boolean }>;
  /** Missed prompt open in the detail / capture screens. */
  missed: MissedPrompt | null;
  /** Where the rule-building flow returns to: the list it was started from. */
  origin: "recent" | "missed";
}

const ui: UIState = {
  screen: "menu",
  cursor: 0,
  toast: "",
  prompt: null,
  list: "allow",
  cands: [],
  tool: "",
  input: "",
  flat: [],
  missed: null,
  origin: "recent",
};

const TOOLS = ["Bash", "PowerShell", "Edit", "Write", "Read", "WebFetch", "Fetch"];
const DISPOSITIONS: Array<{ key: RuleList; label: string; color: string }> = [
  { key: "allow", label: "always allow", color: green },
  { key: "deny", label: "always deny", color: red },
  { key: "ask", label: "ask me (leave to human)", color: yellow },
];

/** Short tag + plain explanation for each reason a prompt went unanswered. */
const CAUSE: Record<MissedCause, { tag: string; color: string; help: string }> = {
  unmatched: { tag: "no rule", color: yellow, help: "No rule matched and the default is not allow. A rule fixes this." },
  "not-live": { tag: "stale?", color: red, help: "Judged stale text, not a waiting prompt. Detection problem: report it with the capture. Workaround: requireLivePrompt false." },
  "no-allow-option": { tag: "no yes", color: red, help: "Would have allowed, but found no allow-once option. Detection problem: report it with the capture." },
  "deny-no-option": { tag: "no no", color: red, help: "A deny rule matched, but found no \"No\" option. Detection problem: report it with the capture." },
  "caret-only": { tag: "choice", color: dim, help: "Multi-choice prompt where only the cursor marks an option. acceptCaretDefault would answer it." },
  "no-recommended": { tag: "choice", color: dim, help: "Multi-choice prompt with no recommended option, or acceptRecommended is off." },
  "gave-up": { tag: "stuck", color: red, help: "Answered repeatedly and the prompt never went away. Report it with the capture." },
  "send-error": { tag: "error", color: red, help: "Sending the keys to the pane failed." },
  undetected: { tag: "unseen", color: red, help: "Reads like a prompt, but nothing in it was recognised. Detection problem: report it with the capture." },
};
const RISK_COLOR: Record<string, string> = { safe: green, routine: cyan, unknown: yellow, risky: red };
const LEARN_LEVELS = ["off", "safe", "routine"] as const;
const LEARN_HELP: Record<string, string> = {
  off: "only suggests",
  safe: "adds rules for read-only commands and file reads",
  routine: "also for build / test / lint / type-check",
};

function riskTag(m: MissedPrompt): string {
  return m.risk ? `${RISK_COLOR[m.risk] ?? ""}${m.risk}${reset}` : `${dim}-${reset}`;
}
function secs(ms: number): string {
  return ms >= 60000 ? `${Math.round(ms / 60000)}m` : `${Math.max(1, Math.round(ms / 1000))}s`;
}

function spaceOn(): boolean {
  if (SESSION && WS) return isSpaceEnabled(spaceKey(SESSION, WS));
  return isGloballyEnabled();
}
function setSpaceOn(on: boolean): void {
  if (SESSION && WS) setSpaceEnabled(spaceKey(SESSION, WS), on);
  else setGloballyEnabled(on);
}

/** Current merged rules, for showing how a seen prompt is handled right now. */
function dispositionFor(p: SeenPrompt): string {
  if (!p.tool) return `${dim}multi-choice${reset}`;
  const ev: ToolEvent = { tool: p.tool, argument: p.argument };
  const { config, rules } = loadConfig();
  const d = evaluate(ev, rules);
  if (d === "deny") return `${red}deny${reset}`;
  if (d === "ask") return `${yellow}ask${reset}`;
  if (d === "allow") return `${green}allow${reset}`;
  if (
    config.defaultDecision !== "allow" &&
    evaluate(ev, { allow: config.defaultAllow ?? [], deny: [], ask: [] }) === "allow"
  ) {
    return `${dim}once (defaultAllow)${reset}`;
  }
  return config.defaultDecision === "allow" ? `${dim}once (default)${reset}` : `${yellow}${config.defaultDecision}${reset}`;
}

function clear(): void {
  process.stdout.write(`${ESC}2J${ESC}H${ESC}?25l`);
}
function visLen(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, "").length;
}
function trunc(s: string, w: number): string {
  if (visLen(s) <= w) return s;
  return s.slice(0, Math.max(0, w - 1)) + "…";
}
function label(ev: SeenPrompt): string {
  const t = ev.tool || ev.kind;
  return ev.argument ? `${t}  ${ev.argument}` : t;
}

const lines: string[] = [];
function out(s = ""): void {
  lines.push(s);
}
function flush(): void {
  clear();
  process.stdout.write(lines.join("\r\n") + "\r\n");
  lines.length = 0;
}
function header(sub: string): void {
  out(`${bold}${cyan} herdr-allow-once${reset}  ${dim}${sub}${reset}`);
  out();
}
function footer(hint: string): void {
  out();
  if (ui.toast) out(` ${green}${ui.toast}${reset}`);
  out(`${dim} ${hint}${reset}`);
}

function row(selected: boolean, text: string): void {
  const cols = Math.min(process.stdout.columns ?? 80, 100) - 3;
  out(selected ? `${inv} ${trunc(text, cols)} ${reset}` : `  ${trunc(text, cols)}`);
}

// ---- screen renderers ------------------------------------------------------

function renderMenu(): void {
  header("config panel");
  const on = spaceOn();
  const { config } = loadConfig();
  const scope = SESSION && WS ? "this space" : "global";
  out(`  auto-accept (${scope}): ${on ? `${green}${bold}ON${reset}` : `${red}${bold}OFF${reset}`}   ${dim}[t] toggle${reset}`);
  out(`  acceptRecommended:    ${config.acceptRecommended ? `${green}ON${reset}` : `${dim}off${reset}`}   ${dim}[r] toggle${reset}`);
  out(`  always allowed:       ${dim}${(config.defaultAllow ?? []).join(", ") || "none"}  (defaultAllow; deny/ask rules win)${reset}`);
  out(`  analyzer:             ${config.analyzer ? `${green}ON${reset}` : `${dim}off${reset}`}   ${dim}[m] toggle · records prompts it did not answer, and why${reset}`);
  out(`  autoLearn:            ${config.autoLearn === "off" ? `${dim}off${reset}` : `${green}${config.autoLearn}${reset}`}   ${dim}[l] cycle · ${LEARN_HELP[config.autoLearn] ?? ""}${reset}`);
  out(`  keep pane text:       ${config.captureMissed ? `${green}ON${reset}` : `${dim}off${reset}`}   ${dim}[c] toggle · of missed prompts, for diagnosis${reset}`);
  out();
  const missedCount = readMissed().length;
  const items = [
    "Recent prompts — turn one into a rule",
    `Missed prompts — why it was not answered${missedCount ? `  ${yellow}(${missedCount})${reset}` : ""}`,
    "Rules — view / remove",
    "Add a custom rule",
    "Open config.json in $EDITOR",
  ];
  items.forEach((t, i) => row(ui.cursor === i, t));
  footer("↑↓ move · enter select · t/r/m/l/c settings · q quit");
}

function renderRecent(): void {
  header("recent prompts");
  const seen = readSeenPrompts();
  if (seen.length === 0) {
    out(`  ${dim}(none seen yet — trigger a permission prompt in a Claude pane)${reset}`);
    footer("esc back · q quit");
    return;
  }
  out(`  ${dim}${"handled".padEnd(16)} seen  prompt${reset}`);
  seen.forEach((p, i) => {
    const disp = dispositionFor(p);
    const pad = " ".repeat(Math.max(0, 16 - visLen(disp)));
    row(ui.cursor === i, `${disp}${pad} ${String(p.count).padStart(3)}  ${label(p)}`);
  });
  footer("↑↓ move · enter decide · esc back · q quit");
}

function renderMissed(): void {
  header("missed prompts");
  const list = readMissed();
  if (list.length === 0) {
    const { config } = loadConfig();
    out(`  ${dim}${config.analyzer ? "(none: every prompt seen was answered or left to you on purpose)" : "(analyzer is off: turn it on with [m] on the menu)"}${reset}`);
    footer("esc back · q quit");
    return;
  }
  out(`  ${dim}${"why".padEnd(8)} ${"risk".padEnd(8)} ${"x".padStart(3)} ${"wait".padStart(5)}  prompt${reset}`);
  list.forEach((m, i) => {
    const c = CAUSE[m.cause];
    const why = `${c.color}${c.tag}${reset}${" ".repeat(Math.max(0, 8 - c.tag.length))}`;
    const risk = `${riskTag(m)}${" ".repeat(Math.max(0, 8 - (m.risk ?? "-").length))}`;
    const learned = m.learned ? ` ${green}[learned]${reset}` : "";
    const what = m.tool ? `${m.tool}  ${m.argument}` : m.kind;
    row(ui.cursor === i, `${why} ${risk} ${String(m.count).padStart(3)} ${secs(m.waitedMs).padStart(5)}  ${what}${learned}`);
  });
  footer("↑↓ move · enter details · x dismiss · C clear all · esc back · q quit");
}

function renderMissedDetail(): void {
  const m = ui.missed!;
  const c = CAUSE[m.cause];
  header("missed prompt");
  out(`  ${bold}${m.tool ? `${m.tool}  ${m.argument}` : m.kind}${reset}`);
  out(`  ${dim}${m.session}:${m.pane} · seen ${m.count}x · waited up to ${secs(m.waitedMs)} · last ${m.lastTs}${reset}`);
  out();
  out(`  why:   ${c.color}${c.tag}${reset}  ${m.reason}`);
  out(`         ${dim}${c.help}${reset}`);
  if (m.risk) out(`  risk:  ${riskTag(m)}  ${dim}${m.riskWhy}${reset}`);
  if (m.learned) out(`  rule:  ${green}${m.learned}${reset}  ${dim}added by autoLearn; remove it under Rules${reset}`);
  else if (m.suggestion) out(`  rule:  ${m.suggestion}  ${dim}exact match, no wildcard${reset}`);
  out();
  const acts: string[] = [];
  if (m.suggestion && !m.learned) acts.push("a add that allow rule");
  if (m.tool) acts.push("b pick a broader / deny / ask rule");
  if (m.capture) acts.push("v view pane text");
  acts.push("x dismiss");
  if (m.risk === "risky" && m.suggestion) out(`  ${red}Judged risky: read the command before allowing it.${reset}`);
  footer(`${acts.join(" · ")} · esc back · q quit`);
}

function captureLines(): string[] {
  return (ui.missed?.capture ?? "").split(/\r?\n/);
}
function renderCapture(): void {
  header("pane text when it was missed");
  const all = captureLines();
  const rows = Math.max(5, (process.stdout.rows ?? 24) - 6);
  const cols = Math.min(process.stdout.columns ?? 80, 160) - 2;
  const top = Math.min(ui.cursor, Math.max(0, all.length - rows));
  for (const l of all.slice(top, top + rows)) out(` ${trunc(l.replace(/\x1b\[[0-9;]*m/g, ""), cols)}`);
  footer(`↑↓ scroll (${top + 1}-${Math.min(all.length, top + rows)} of ${all.length}) · esc back · q quit`);
}

function renderDecide(): void {
  const p = ui.prompt!;
  header("make a rule");
  out(`  ${bold}${label(p)}${reset}`);
  out(`  ${dim}handled now: ${reset}${dispositionFor(p)}`);
  out();
  if (!p.tool) {
    out(`  ${dim}This is a multi-choice prompt with no tool, so it can't be matched`);
    out(`  by a rule. To auto-pick its recommended option, turn on`);
    out(`  acceptRecommended on the menu.${reset}`);
    footer("esc back · q quit");
    return;
  }
  const opts = [...DISPOSITIONS, { key: "once" as const, label: "allow once only (remove any rule)", color: dim }];
  opts.forEach((o, i) => row(ui.cursor === i, `${o.color}${o.label}${reset}`));
  footer("↑↓ move · enter choose · esc back · q quit");
}

function renderBreadth(): void {
  const p = ui.prompt!;
  header(`${ui.list} — pick how broad`);
  out(`  ${bold}${label(p)}${reset}`);
  out();
  ui.cands.forEach((c, i) => row(ui.cursor === i, `${c.rule}   ${dim}${c.label}${reset}`));
  footer("↑↓ move · enter add rule · esc back · q quit");
}

function renderRules(): void {
  header("rules");
  const own = ownRules(path!);
  const { rules } = loadConfig();
  const flat: Array<{ list: RuleList; rule: string; own: boolean }> = [];
  (["deny", "ask", "allow"] as RuleList[]).forEach((list) => {
    for (const r of own[list]) flat.push({ list, rule: r, own: true });
  });
  // Seeded (read-only) rules = merged minus own.
  (["deny", "ask", "allow"] as RuleList[]).forEach((list) => {
    const ownSet = new Set(own[list]);
    for (const r of rules[list]) if (!ownSet.has(r)) flat.push({ list, rule: r, own: false });
  });
  ui.flat = flat;
  if (flat.length === 0) {
    out(`  ${dim}(no rules yet)${reset}`);
    footer("esc back · q quit");
    return;
  }
  const color = (l: RuleList) => (l === "deny" ? red : l === "ask" ? yellow : green);
  flat.forEach((f, i) => {
    const tag = `${color(f.list)}${f.list.padEnd(5)}${reset}`;
    const origin = f.own ? "" : ` ${dim}(seeded, read-only)${reset}`;
    row(ui.cursor === i, `${tag} ${f.rule}${origin}`);
  });
  footer("↑↓ move · x remove (own only) · esc back · q quit");
}

function renderAddTool(): void {
  header("add rule — pick a tool");
  TOOLS.forEach((t, i) => row(ui.cursor === i, t));
  row(ui.cursor === TOOLS.length, `${dim}other (type a name)…${reset}`);
  footer("↑↓ move · enter select · esc back · q quit");
}

function renderAddDecision(): void {
  header(`add rule — ${ui.tool}`);
  DISPOSITIONS.forEach((o, i) => row(ui.cursor === i, `${o.color}${o.label}${reset}`));
  footer("↑↓ move · enter select · esc back · q quit");
}

function renderAddPattern(): void {
  header(`add rule — ${ui.list} ${ui.tool}`);
  out(`  ${dim}Type a glob (only * is special), or leave empty to match the whole tool.`);
  out(`  e.g. git push *   or   *.md   — tested against the command line / file path.${reset}`);
  out();
  const preview = ui.input ? `${ui.tool}(${ui.input})` : ui.tool;
  out(`  pattern: ${bold}${ui.input}${reset}${inv} ${reset}`);
  out(`  ${dim}rule: ${preview}${reset}`);
  footer("enter save · backspace edit · esc cancel");
}

function render(): void {
  switch (ui.screen) {
    case "menu": return renderMenu();
    case "recent": return renderRecent();
    case "missed": return renderMissed();
    case "misseddetail": return renderMissedDetail();
    case "capture": return renderCapture();
    case "decide": return renderDecide();
    case "breadth": return renderBreadth();
    case "rules": return renderRules();
    case "addtool": return renderAddTool();
    case "adddecision": return renderAddDecision();
    case "addpattern": return renderAddPattern();
  }
}
function draw(): void {
  render();
  flush();
}

// ---- navigation helpers ----------------------------------------------------

function go(screen: Screen): void {
  ui.screen = screen;
  ui.cursor = 0;
  draw();
}
function countFor(screen: Screen): number {
  switch (screen) {
    case "menu": return 5;
    case "recent": return readSeenPrompts().length;
    case "missed": return readMissed().length;
    case "capture": return captureLines().length;
    case "decide": return ui.prompt?.tool ? 4 : 0;
    case "breadth": return ui.cands.length;
    case "rules": return ui.flat.length;
    case "addtool": return TOOLS.length + 1;
    case "adddecision": return DISPOSITIONS.length;
    default: return 0;
  }
}
function move(delta: number): void {
  const n = countFor(ui.screen);
  if (n === 0) return;
  if (ui.screen === "capture") ui.cursor = Math.max(0, Math.min(n - 1, ui.cursor + delta));
  else ui.cursor = (ui.cursor + delta + n) % n;
  draw();
}

function toast(s: string): void {
  ui.toast = s;
}

// ---- actions ---------------------------------------------------------------

function openEditor(): void {
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "vi");
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
  process.stdout.write(`${ESC}?25h`);
  spawnSync(editor, [path!], { stdio: "inherit" });
  process.stdin.resume();
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  toast("saved — watcher reloads on its next poll");
  draw();
}

function applyOnce(p: SeenPrompt): void {
  const ev: ToolEvent = { tool: p.tool, argument: p.argument };
  const own = ownRules(path!);
  let removed = 0;
  for (const list of ["allow", "deny", "ask"] as RuleList[]) {
    for (const r of own[list]) if (ruleMatches(parseRule(r), ev)) removed += removeRule(path!, r);
  }
  toast(removed ? `removed ${removed} rule(s) — back to allow-once` : "no matching own rule to remove");
}

// ---- key handling ----------------------------------------------------------

function onKey(str: string | undefined, key: readline.Key): void {
  const name = key.name ?? "";
  if (key.ctrl && name === "c") return shutdown();
  if (ui.toast) ui.toast = ""; // clear stale toast on next action

  if (ui.screen === "addpattern") return onPatternKey(str, key);

  if (name === "q") return shutdown();
  if (name === "up" || name === "k") return move(-1);
  if (name === "down" || name === "j") return move(1);

  if (name === "escape" || name === "backspace" || name === "left" || name === "h") {
    // step back up the stack
    const back: Partial<Record<Screen, Screen>> = {
      recent: "menu", rules: "menu", addtool: "menu",
      missed: "menu", misseddetail: "missed", capture: "misseddetail",
      decide: ui.origin === "missed" ? "misseddetail" : "recent", breadth: "decide",
      adddecision: "addtool", addpattern: "adddecision",
    };
    const to = back[ui.screen];
    if (to) return go(to);
    return;
  }

  switch (ui.screen) {
    case "menu": return onMenuKey(name);
    case "recent": return onRecentKey(name);
    case "missed": return onMissedKey(name, str);
    case "misseddetail": return onMissedDetailKey(name);
    case "decide": return onDecideKey(name);
    case "breadth": return onBreadthKey(name);
    case "rules": return onRulesKey(name);
    case "addtool": return onAddToolKey(name);
    case "adddecision": return onAddDecisionKey(name);
  }
}

function onMenuKey(name: string): void {
  if (name === "t") { setSpaceOn(!spaceOn()); return draw(); }
  if (name === "r") { const { config } = loadConfig(); setFlag(path!, "acceptRecommended", !config.acceptRecommended); return draw(); }
  if (name === "m") { const { config } = loadConfig(); setFlag(path!, "analyzer", !config.analyzer); return draw(); }
  if (name === "c") { const { config } = loadConfig(); setFlag(path!, "captureMissed", !config.captureMissed); return draw(); }
  if (name === "l") {
    const { config } = loadConfig();
    const next = LEARN_LEVELS[(LEARN_LEVELS.indexOf(config.autoLearn) + 1) % LEARN_LEVELS.length]!;
    setFlag(path!, "autoLearn", next);
    toast(next === "off" ? "autoLearn off: rules are only suggested" : `autoLearn ${next}: ${LEARN_HELP[next]}, exact commands only`);
    return draw();
  }
  if (name !== "return") return;
  if (ui.cursor === 0) { ui.origin = "recent"; return go("recent"); }
  if (ui.cursor === 1) return go("missed");
  if (ui.cursor === 2) return go("rules");
  if (ui.cursor === 3) return go("addtool");
  if (ui.cursor === 4) return openEditor();
}

function onMissedKey(name: string, str: string | undefined): void {
  const list = readMissed();
  if (str === "C") { clearMissed(); toast("cleared"); ui.cursor = 0; return draw(); }
  const m = list[ui.cursor];
  if (!m) return;
  if (name === "x") {
    dismissMissed(missedKey(m));
    ui.cursor = Math.max(0, Math.min(ui.cursor, list.length - 2));
    return draw();
  }
  if (name !== "return") return;
  ui.missed = m;
  go("misseddetail");
}

function onMissedDetailKey(name: string): void {
  const m = ui.missed!;
  if (name === "x") { dismissMissed(missedKey(m)); toast("dismissed"); return go("missed"); }
  if (name === "v" && m.capture) return go("capture");
  if (name === "a" && m.suggestion && !m.learned) {
    addRule(path!, "allow", m.suggestion);
    dismissMissed(missedKey(m));
    toast(`allow: ${m.suggestion}`);
    return go("missed");
  }
  if (name === "b" && m.tool) {
    // Hand over to the rule builder the recent-prompts screen uses.
    ui.prompt = {
      tool: m.tool, argument: m.argument, kind: m.kind, signature: m.signature,
      firstTs: m.firstTs, lastTs: m.lastTs, count: m.count, disposition: "skip", decision: null,
    };
    ui.origin = "missed";
    return go("decide");
  }
}

function onRecentKey(name: string): void {
  if (name !== "return") return;
  const seen = readSeenPrompts();
  const p = seen[ui.cursor];
  if (!p) return;
  ui.prompt = p;
  go("decide");
}

function onDecideKey(name: string): void {
  if (name !== "return") return;
  const p = ui.prompt!;
  if (!p.tool) return;
  if (ui.cursor < 3) {
    ui.list = DISPOSITIONS[ui.cursor]!.key;
    const { candidates, suggested } = candidatesFor(p.tool, p.argument);
    ui.cands = candidates;
    ui.screen = "breadth";
    ui.cursor = suggested;
    return draw();
  }
  // "allow once only"
  applyOnce(p);
  go(ui.origin);
}

function onBreadthKey(name: string): void {
  if (name !== "return") return;
  const c = ui.cands[ui.cursor];
  if (!c) return;
  addRule(path!, ui.list, c.rule);
  toast(`${ui.list}: ${c.rule}`);
  if (ui.origin === "missed" && ui.missed) dismissMissed(missedKey(ui.missed));
  go(ui.origin);
}

function onRulesKey(name: string): void {
  if (name !== "x") return;
  const f = ui.flat[ui.cursor];
  if (!f) return;
  if (!f.own) { toast("seeded rule — edit ~/.claude/settings.json to change it"); return draw(); }
  removeRule(path!, f.rule);
  toast(`removed ${f.rule}`);
  ui.cursor = Math.max(0, ui.cursor - 1);
  draw();
}

function onAddToolKey(name: string): void {
  if (name !== "return") return;
  if (ui.cursor < TOOLS.length) {
    ui.tool = TOOLS[ui.cursor]!;
    return go("adddecision");
  }
  // "other (type)" — reuse the pattern screen's text input for the tool name.
  ui.tool = "";
  ui.input = "";
  ui.list = "allow";
  ui.screen = "addpattern";
  ui.toast = "type a tool name, enter; then you'll pick allow/deny/ask";
  // Flag: when tool is empty we're typing the tool name, not a pattern.
  typingTool = true;
  draw();
}

function onAddDecisionKey(name: string): void {
  if (name !== "return") return;
  ui.list = DISPOSITIONS[ui.cursor]!.key;
  ui.input = "";
  typingTool = false;
  go("addpattern");
}

let typingTool = false;

function onPatternKey(str: string | undefined, key: readline.Key): void {
  const name = key.name ?? "";
  if (name === "escape") { typingTool = false; return go("addtool"); }
  if (name === "return") {
    if (typingTool) {
      const t = ui.input.trim();
      if (!t) { toast("tool name required"); return draw(); }
      ui.tool = t;
      typingTool = false;
      return go("adddecision");
    }
    const rule = ui.input.trim() ? `${ui.tool}(${ui.input.trim()})` : ui.tool;
    addRule(path!, ui.list, rule);
    toast(`${ui.list}: ${rule}`);
    return go("menu");
  }
  if (name === "backspace") { ui.input = ui.input.slice(0, -1); return draw(); }
  if (str && str.length === 1 && !key.ctrl && !key.meta && str >= " ") {
    ui.input += str;
    return draw();
  }
}

// ---- lifecycle -------------------------------------------------------------

function shutdown(): void {
  process.stdout.write(`${ESC}?25h${reset}\r\n`);
  if (process.stdin.isTTY) {
    try { process.stdin.setRawMode(false); } catch { /* noop */ }
  }
  process.exit(0);
}

function main(): void {
  if (!path) {
    process.stderr.write("herdr-allow-once: no HERDR_PLUGIN_CONFIG_DIR — run this as a herdr pane.\n");
    process.exit(1);
  }
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.on("keypress", (str: string | undefined, key: readline.Key) => {
    try { onKey(str, key); } catch (e) { toast(`error: ${(e as Error).message}`); draw(); }
  });
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  // `… edit.js missed` (the prefix+m keybind) opens straight on the missed list.
  if (process.argv.includes("missed")) ui.screen = "missed";
  draw();
}

main();
