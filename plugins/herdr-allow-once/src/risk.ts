import type { ToolEvent } from "./rules.js";

/**
 * How risky a tool use is, judged from its text alone. Deterministic and
 * deliberately conservative: it exists so the analyzer can tell "this was only
 * looking at things" from everything else, and anything it does not positively
 * recognise is "unknown", never "safe".
 *
 *   safe     reads or prints; changes nothing (ls, cat, grep, git status …)
 *   routine  runs the project's own checks: build, test, lint, type-check.
 *            Executes project code, but is what an agent does all day.
 *   unknown  not recognised. Could be anything.
 *   risky    recognisably destructive or far-reaching (rm, git push, sudo …)
 */
export type RiskLevel = "safe" | "routine" | "unknown" | "risky";

export interface Risk {
  level: RiskLevel;
  /** Short reason, shown in the panel. */
  why: string;
}

const ORDER: RiskLevel[] = ["safe", "routine", "unknown", "risky"];
const worse = (a: Risk, b: Risk): Risk => (ORDER.indexOf(b.level) > ORDER.indexOf(a.level) ? b : a);

const SHELL = /^(bash|powershell|pwsh|shell|zsh|sh)$/i;

/** Programs that only read or print. */
const READ_ONLY = new Set([
  "ls", "dir", "pwd", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "which", "where",
  "echo", "printf", "test", "true", "false", "sort", "uniq", "cut", "tr", "jq", "stat", "file", "du",
  "df", "tree", "basename", "dirname", "realpath", "date", "whoami", "hostname", "uname", "type",
  "diff", "cmp", "nl", "column", "cd", "get-childitem", "get-content", "select-string", "get-location",
  "test-path", "write-output", "write-host", "measure-object", "select-object", "sort-object",
]);
const GIT_READ = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog"]);

/** Programs whose mere presence makes the command destructive or far-reaching. */
const RISKY = new Set([
  "rm", "rmdir", "del", "erase", "rd", "mv", "move", "dd", "mkfs", "format", "chmod", "chown", "sudo", "su",
  "kill", "pkill", "taskkill", "shutdown", "reboot", "remove-item", "move-item", "set-content", "clear-content",
  "stop-process", "invoke-expression", "iex", "invoke-webrequest", "curl", "wget", "ssh", "scp", "docker",
  "kubectl", "terraform", "truncate", "shred", "crontab", "reg", "sc", "net",
]);
const GIT_RISKY = new Set(["push", "reset", "clean", "rebase", "checkout", "restore", "rm", "filter-branch", "gc"]);

const PKG = new Set(["npm", "pnpm", "yarn", "bun"]);
const CHECK_SCRIPT = /^(test|tests|lint|build|typecheck|type-check|check|tsc|format:check|ci:test)\b/i;
const NPX_CHECK = new Set(["tsc", "vue-tsc", "eslint", "vitest", "jest", "prettier", "biome", "playwright"]);

/** Split a command line on `&&`, `||`, `;`, `|` and newlines, outside quotes. */
export function splitCommand(cmd: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < cmd.length) cur += cmd[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    const two = cmd.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      out.push(cur);
      cur = "";
      i++;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "\n") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Text with quoted strings blanked, so operators inside quotes are not seen. */
function unquoted(s: string): string {
  return s.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'[^']*'/g, "''");
}

function classifySegment(segment: string): Risk {
  let words = segment.split(/\s+/).filter(Boolean);
  // `timeout 190 node …` / `time cmd`: judge the wrapped command.
  while (words.length > 1 && /^(timeout|time|nice|nohup)$/i.test(words[0]!)) {
    words = words.slice(/^timeout$/i.test(words[0]!) ? 2 : 1);
  }
  // `… | xargs cmd`: xargs runs `cmd` on its input, so `cmd` is what matters.
  if (/^xargs$/i.test(words[0] ?? "")) {
    // Skip xargs' own leading flags (and the value of those that take one).
    let i = 1;
    while (i < words.length && words[i]!.startsWith("-")) i += /^-[IndLPs]$/.test(words[i]!) ? 2 : 1;
    const inner = words.slice(i);
    if (inner.length === 0) return { level: "unknown", why: "`xargs` with no command" };
    return classifySegment(inner.join(" "));
  }
  const prog = (words[0] ?? "").toLowerCase().replace(/\.exe$/, "");
  const sub = (words[1] ?? "").toLowerCase();
  const rest = words.slice(1);
  if (!prog) return { level: "unknown", why: "empty command" };
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) return { level: "unknown", why: "sets an environment variable" };

  if (RISKY.has(prog)) return { level: "risky", why: `\`${prog}\` can delete, overwrite or reach outside the project` };

  if (prog === "git") {
    if (GIT_RISKY.has(sub)) return { level: "risky", why: `\`git ${sub}\` rewrites or publishes work` };
    if (GIT_READ.has(sub)) return { level: "safe", why: `\`git ${sub}\` only reads` };
    return { level: "unknown", why: `\`git ${sub || "…"}\` is not on the read-only list` };
  }
  if (prog === "find") {
    if (rest.some((w) => /^-(delete|exec|execdir|ok|fprint)/.test(w))) {
      return { level: "risky", why: "`find` with -delete / -exec acts on what it finds" };
    }
    return { level: "safe", why: "`find` only lists" };
  }
  if (prog === "sed") {
    if (rest.some((w) => /^-[a-z]*i/.test(w) || w === "--in-place")) {
      return { level: "risky", why: "`sed -i` edits files in place" };
    }
    return { level: "unknown", why: "`sed` script can write files" };
  }
  if (READ_ONLY.has(prog)) return { level: "safe", why: `\`${prog}\` only reads or prints` };

  if (PKG.has(prog)) {
    if (sub === "test" || sub === "t") return { level: "routine", why: `runs the project's tests` };
    if ((sub === "run" || sub === "run-script") && CHECK_SCRIPT.test(words[2] ?? "")) {
      return { level: "routine", why: `runs the project's \`${words[2]}\` script` };
    }
    if (prog !== "npm" && CHECK_SCRIPT.test(sub)) return { level: "routine", why: `runs the project's \`${sub}\` script` };
    if (/^(publish|install|i|add|remove|uninstall|link|exec|dlx|x)$/.test(sub)) {
      return { level: "unknown", why: `\`${prog} ${sub}\` installs or runs packages` };
    }
    return { level: "unknown", why: `\`${prog} ${sub || "…"}\` is not a known check` };
  }
  if (prog === "npx" || prog === "bunx") {
    const tool = (rest.find((w) => !w.startsWith("-")) ?? "").toLowerCase();
    if (NPX_CHECK.has(tool)) {
      if (rest.some((w) => /^--(fix|write|update|updateSnapshot)$/i.test(w) || w === "-u")) {
        return { level: "unknown", why: `\`${tool}\` with a flag that rewrites files` };
      }
      return { level: "routine", why: `runs \`${tool}\`, a project check` };
    }
    return { level: "unknown", why: `\`npx ${tool || "…"}\` runs an arbitrary package` };
  }
  if (NPX_CHECK.has(prog)) {
    if (rest.some((w) => /^--(fix|write|update|updateSnapshot)$/i.test(w) || w === "-u")) {
      return { level: "unknown", why: `\`${prog}\` with a flag that rewrites files` };
    }
    return { level: "routine", why: `runs \`${prog}\`, a project check` };
  }
  if ((prog === "dotnet" || prog === "cargo" || prog === "go") && /^(build|test|check|vet|clippy)$/.test(sub)) {
    return { level: "routine", why: `\`${prog} ${sub}\` builds or tests the project` };
  }
  if (prog === "pytest") return { level: "routine", why: "runs the project's tests" };

  return { level: "unknown", why: `\`${prog}\` is not a recognised command` };
}

function classifyCommand(cmd: string): Risk {
  const bare = unquoted(cmd);
  if (/<<|\$\(|`|<\(|>\(/.test(bare)) {
    return { level: "unknown", why: "uses a heredoc or command substitution" };
  }
  // Any redirect to a file writes; `2>&1` and null sinks do not.
  const redirects = bare.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*(?:\/dev\/null|\$null|nul)\b/gi, "");
  if (/>/.test(redirects)) return { level: "risky", why: "redirects output into a file" };

  const segments = splitCommand(cmd);
  if (segments.length === 0) return { level: "unknown", why: "empty command" };
  let total: Risk = { level: "safe", why: "" };
  for (const s of segments) {
    const r = classifySegment(s);
    total = total.why ? worse(total, r) : r;
  }
  if (segments.length > 1 && total.level !== "risky" && total.level !== "unknown") {
    return {
      level: total.level,
      why: total.level === "safe" ? "every part only reads or prints" : "every part reads or runs a project check",
    };
  }
  return total;
}

export function classifyRisk(ev: ToolEvent): Risk {
  const tool = ev.tool.toLowerCase();
  if (tool === "read") return { level: "safe", why: "reads a file" };
  if (tool === "edit" || tool === "write") return { level: "unknown", why: "changes a file" };
  if (SHELL.test(ev.tool)) {
    if (!ev.argument.trim()) return { level: "unknown", why: "command text not captured" };
    return classifyCommand(ev.argument);
  }
  return { level: "unknown", why: `\`${ev.tool}\` is not a recognised tool` };
}

/** Is `level` within what an autoLearn setting accepts? */
export function withinLearnLevel(level: RiskLevel, setting: string): boolean {
  if (setting === "safe") return level === "safe";
  if (setting === "routine") return level === "safe" || level === "routine";
  return false;
}
