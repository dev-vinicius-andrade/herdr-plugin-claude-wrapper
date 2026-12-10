# herdr

[![CI](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml)

Herd Claude Code terminals. When you run Claude Code in **accept-edits** mode it
still stops to ask permission for commands, MCP calls and anything outside the
edit allowlist. `herdr` auto-answers those prompts with **"allow once"** (option
1, the one-time *Yes*), driven by config and seeded from your existing
`~/.claude/settings.json` so it still refuses what you already deny.

Two mechanisms, use either or both:

| Path | What it is | Robust? | Covers |
|------|------------|---------|--------|
| **Hook** | A `PreToolUse` hook Claude Code runs itself. Returns `allow`/`deny`/`ask`. | Strong — official API, no screen-scraping. | Tool-permission prompts only. |
| **PTY** | `herdr` wraps `claude` in a pseudo-terminal, watches output, sends the keystroke. | Best-effort — parses the TUI. | Every prompt (trust folder, edits, tools). |

The hook is the reliable core; the PTY path catches prompts a hook can't see.

> **Running inside [herdr](https://herdr.dev)?** Use the native plugin instead of
> this wrapper: [`plugins/herdr-allow-once`](plugins/herdr-allow-once) — it talks
> to herdr's socket API (no PTY wrapping) and installs with
> `herdr plugin install dev-vinicius-andrade/herdr-plugin-claude-wrapper/plugins/herdr-allow-once`.
> This root wrapper is for running `claude` in a plain terminal, outside herdr.

## Install

### Download

```bash
git clone https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper.git herdr
cd herdr
```

No git? Grab the ZIP from the repo's **Code → Download ZIP** and extract it.

### Quickstart (the OS you run claude on)

```bash
npm install          # builds the native node-pty module
npm run build        # compile TypeScript -> dist/
npm link             # optional: expose a global `herdr` command
herdr -- --version   # verify (wraps claude)
```

Then run `herdr --` in place of `claude`. See [PTY path](#pty-path--wrap-claude).

Node 18+ (tested on 22/26). `node-pty` is a native module — **install it on the
OS you run claude on**. `node_modules` built on Windows will not load under
WSL/Linux (and vice versa); reinstall per-OS.

### WSL / Linux

```bash
cd /mnt/e/repos/pocs/herdr
rm -rf node_modules package-lock.json
npm install
```

If `npm install` prints `install scripts blocked ... node-pty` (npm's
`allowScripts` policy), the native binary did **not** build. Build it:

```bash
cd node_modules/node-pty && node scripts/prebuild.js || npx -y node-gyp rebuild
cd ../.. && node -e "require('node-pty');console.log('ok')"
```

Needs `python3`, `make`, `g++`. `dist/` is plain JS and portable — no need to
rebuild it per-OS, only `node_modules`.

### Global `herdr` command

```bash
npm run build && npm link   # run in the OS you use claude on
herdr help
```

`npm link` is per-OS (native `node_modules` differ). After linking, run `herdr`
from any directory; it reads `herdr.config.json` from the current dir.

## PTY path — wrap claude

```powershell
node dist/cli.js            # same as: herdr run
node dist/cli.js -- --model opus   # args after -- go to claude
```

Use `claude` exactly as normal; herdr sits in the middle and answers prompts.

Flags:

| Flag | Effect |
|------|--------|
| `-c, --config <path>` | Config file (default `./herdr.config.json` if present) |
| `--cmd <command>` | Command to wrap (default `claude`) |
| `--default <allow\|ask\|deny>` | Decision for prompts no rule matches |
| `--dry-run` | Detect + log, send nothing (watch it before trusting it) |
| `--no-approve` | Transparent pass-through |
| `--log <file>` | Append JSONL decisions |

**Recommended first run:** `node dist/cli.js --dry-run --log herdr.log` then read
`herdr.log` to confirm it recognises your prompts before it answers them.

## Hook path — install into Claude Code

```powershell
node dist/cli.js hook --out herdr-hook.js
```

Prints a `hooks.PreToolUse` snippet — merge it into your Claude `settings.json`.
The hook is dependency-free, reads `herdr.config.json` (override with env
`HERDR_CONFIG`) and your Claude settings at runtime. `autoApprove:false` makes it
defer to Claude's normal prompt.

## Config (`herdr.config.json`)

`node dist/cli.js init` writes defaults:

```jsonc
{
  "autoApprove": true,            // master switch
  "seedFromClaudeSettings": true, // merge ~/.claude/settings.json allow/deny/ask
  "claudeSettingsPath": null,     // override the settings path
  "mode": "pty",                  // pty | hook | both (informational)
  "allow": [],                    // herdr's own rules, Claude syntax: "Bash(npm *)"
  "deny": [],
  "ask": [],
  "defaultDecision": "allow",     // unmatched prompt -> "allow" == allow once
  "promptKinds": ["tool", "edit"],// PTY only answers these kinds (also: trust, other)
  "approveUnparseable": false,    // PTY: act even when it can't read the tool/command
  "promptPatterns": [],           // extra regexes that also mark a prompt
  "logFile": null,
  "dryRun": false
}
```

### Rules

Claude Code syntax: `Tool` or `Tool(glob)`, `*` = any chars.
Precedence **deny > ask > allow**; unmatched falls to `defaultDecision`.

- `deny` → herdr answers **No** (PTY) / returns `deny` (hook).
- `ask`  → herdr **leaves it for you** — no keystroke.
- `allow` / unmatched+`defaultDecision:"allow"` → **allow once**.

Seeding from your settings means the deny list (`rm -rf ...`, etc.) is honoured
automatically — herdr will not auto-approve those.

## Inspect seeded rules

```powershell
node dist/cli.js settings
```

## Safety

- `defaultDecision:"allow"` is close to *skip permissions* in effect. The
  guardrail is your Claude `deny`/`ask` lists, which herdr respects. Keep them.
- For a tighter stance: set `defaultDecision:"ask"` and put only what you trust
  in `allow` — herdr then auto-approves just those and leaves the rest to you.
- The PTY path parses a text UI; Claude Code TUI changes can break detection.
  `--dry-run` first, and add `promptPatterns` if a prompt isn't caught.

## Notes

- Windows: `claude` is a `.cmd` shim, so herdr spawns it via `cmd.exe`, which
  prints a short ConPTY/title sequence at startup. Cosmetic.
- Status: MVP. Hook path well-covered by tests; PTY detection is best-effort.

## Dev

```powershell
npm run build   # tsc
npm test        # node --test on dist
npm run dev     # tsc --watch
```

Pure logic (`rules`, `detector`) is unit-tested; the PTY runner is integration
territory — exercise it with `--dry-run` against a real `claude`.
