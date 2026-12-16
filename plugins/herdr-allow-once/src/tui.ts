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

type Screen = "menu" | "recent" | "decide" | "breadth" | "rules" | "addtool" | "adddecision" | "addpattern";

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
};

const TOOLS = ["Bash", "PowerShell", "Edit", "Write", "Read", "WebFetch", "Fetch"];
const DISPOSITIONS: Array<{ key: RuleList; label: string; color: string }> = [
  { key: "allow", label: "always allow", color: green },
  { key: "deny", label: "always deny", color: red },
  { key: "ask", label: "ask me (leave to human)", color: yellow },
];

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
  out();
  const items = [
    "Recent prompts — turn one into a rule",
    "Rules — view / remove",
    "Add a custom rule",
    "Open config.json in $EDITOR",
  ];
  items.forEach((t, i) => row(ui.cursor === i, t));
  footer("↑↓ move · enter select · t/r toggle · q quit");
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
    case "menu": return 4;
    case "recent": return readSeenPrompts().length;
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
  ui.cursor = (ui.cursor + delta + n) % n;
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
      decide: "recent", breadth: "decide",
      adddecision: "addtool", addpattern: "adddecision",
    };
    const to = back[ui.screen];
    if (to) return go(to);
    return;
  }

  switch (ui.screen) {
    case "menu": return onMenuKey(name);
    case "recent": return onRecentKey(name);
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
  if (name !== "return") return;
  if (ui.cursor === 0) return go("recent");
  if (ui.cursor === 1) return go("rules");
  if (ui.cursor === 2) return go("addtool");
  if (ui.cursor === 3) return openEditor();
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
  go("recent");
}

function onBreadthKey(name: string): void {
  if (name !== "return") return;
  const c = ui.cands[ui.cursor];
  if (!c) return;
  addRule(path!, ui.list, c.rule);
  toast(`${ui.list}: ${c.rule}`);
  go("recent");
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
  draw();
}

main();
