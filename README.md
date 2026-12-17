# herdr

[![CI](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml)

Auto-answer Claude Code permission prompts with **"allow once"** — so an agent in
**accept-edits** mode stops interrupting you for every command, MCP call or action
outside the edit allowlist. Driven by config and seeded from your
`~/.claude/settings.json`, so it still refuses what you already deny.

🔗 **Live site:** [cm.site.andradev.io](https://cm.site.andradev.io/) ·
🛟 **[Troubleshooting](plugins/herdr-allow-once/TROUBLESHOOTING.md)**

Two ways to run it:

| Use it as | When |
|-----------|------|
| **[herdr plugin](plugins/herdr-allow-once)** (recommended) | You run `claude` inside [herdr](https://herdr.dev) panes. Talks to herdr's socket API — no PTY wrapping. |
| **Standalone wrapper + hook** | You run `claude` in a plain terminal, outside herdr. |

## herdr plugin — install (v0.10.3)

**New in 0.10.3:**
- **Answered count is per space** — each space's badge (`● on ✓N`) and the status panel now show how many prompts *that space* answered, not one global total repeated on every badge. The panel also shows the grand total (`all:`). Matches the per-space pause model.

**New in 0.10.2 (fix):**
- **`prefix+e` / `prefix+m` did nothing under fnm / nvm / volta** — herdr starts a plugin pane with the server's PATH, where `node` is often missing, so opening the panel failed with "cannot find the file specified". The keys now run a launcher that setup writes with node's full path. Existing keybinds are converted in place; load them with `herdr server reload-config`.

**New in 0.10.1 (fix):**
- **Keybinds named in herdr's help** — a binding written by an older version had no `description` and showed as "custom command" under `prefix+?`. Setup now adds the missing description to the plugin's own bindings; one you already have is left as is.

**New in 0.10.0:**
- **Analyzer** — a prompt left unanswered for 3 s is recorded with the reason (no rule, detection problem, multi-choice), a risk judgement and the pane text. **`prefix+m`** opens the list; from there add the exact allow rule, build a broader one, or view what the pane showed.
- **`autoLearn`** (off by default) — let the analyzer add, by itself, the exact-command allow rule for a prompt it judges `safe` or `routine`. Never for unknown or risky commands, never a wildcard.
- All of it is switched from the panel: `m` analyzer, `l` autoLearn, `c` keep pane text.

**New in 0.9.5 (fixes):**
- **Prompts no longer left waiting after the first answer** — an answered prompt still on screen 1.5 s later is answered again, which covers identical prompts queued back to back by agents and keys that never landed.
- **Full path for diffs opened in the IDE** — the "Opened changes in Visual Studio Code" layout gives rules the whole path again (0.9.4 regression).

**New in 0.9.4 (fix):**
- **Edit / Write rules see the real file path** — the path is read from the prompt's header, not guessed from the diff, so `Edit(*.env)` or `Edit(src/*)` match the file being changed.

**New in 0.9.3 (fixes):**
- **Real prompts were skipped as stale** (0.9.1 regression) — the status line, background-agent list and notes Claude draws around a prompt no longer count against it.
- **Rules match the command, not Claude's note under it** — with a note such as "This command requires approval" present, `allow` / `deny` / `ask` rules were tested against the note.

**New in 0.9.2:**
- **Read and Edit allowed by default** — new `defaultAllow` (`["Read", "Edit"]`) keeps file reads and edits flowing even in whitelist mode; `deny` / `ask` rules still win, `[]` turns it off.
- **Read / Write recognised** — a read prompt is matched as `Read(path)` instead of `Bash`, file creation as `Write`; an `Edit` rule covers both edit and creation.

**New in 0.9.1 (safety):**
- **Only live prompts are answered** — prompt-like text that is not the last thing in a pane (a `cat` of a log, an old transcript) is left alone, and the pane is re-read right before keys are sent.
- **`acceptRecommended` narrowed** — never applies to Yes/No permission prompts, and needs an explicit `(recommended)` / `(default)` label; set `acceptCaretDefault` to also accept the cursor-marked option (the old behaviour).

**New in 0.9.0:**
- **Interactive config panel (no pattern-writing)** — `prefix+e` opens a TUI that lists the prompts the watcher actually saw and turns any into an **always-allow / deny / ask** rule in a couple of keystrokes; you pick how broad (`Bash(git push *)` vs `Bash(git *)` vs `Bash`) from a generated menu. Plus a custom-rule builder, rule management, and toggles. No regex, no raw JSON.
- **Default keybinds** (0.8.0) — setup binds `prefix+a` (toggle, current space) and `prefix+e` (open the panel); each skipped if the key's already bound.
- **Per-space toggle** (0.7.0) — `prefix+a` pauses auto-accept for the **current space only**.
- **Rules in `config.json`** — allow/deny/ask in Claude-Code syntax, plus opt-in `acceptRecommended`; the watcher **hot-reloads** edits (no restart).
- **Multi-session watcher** (0.4.0) — one watcher covers every herdr session; Windows install-cleanup lock fixed (0.3.2).

If you use **herdr 0.9+**, install straight from GitHub — no clone, no manual build:

```bash
herdr plugin install dev-vinicius-andrade/herdr-plugin-claude-wrapper/plugins/herdr-allow-once
```

That one command is the whole setup. On install herdr builds the plugin and runs
a setup step that **binds `prefix+a`** to toggle it (pausing only the **current
space** — other spaces keep answering) and **`prefix+e`** to open the config
panel, **adds a sidebar badge** so you can see it's live, and **starts the
watcher** — **enabled by default**. Config
edits back up `config.toml` first. **Relaunch herdr once** so the keybinding and
badge load. From then on it watches your panes **across every herdr session** and
picks "allow once" whenever a Claude agent shows a permission prompt — per your
rules, seeded from `~/.claude/settings.json`.

Manage it:

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.status   # state + recent decisions
# prefix+a toggles the current space on/off; or:
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.disable  # pause
herdr plugin update dev-vinicius-andrade.herdr-allow-once --yes           # pull latest
herdr plugin uninstall dev-vinicius-andrade.herdr-allow-once              # remove
```

Rules live in the plugin's `config.json` (install scaffolds a starter): allow /
deny / ask patterns in Claude-Code syntax (`Bash(git *)`, `Edit(*.md)`),
precedence deny > ask > allow > `defaultDecision`. Opt-in `acceptRecommended`
accepts the option a non-Yes/No prompt marks as default (and declines when none
is marked). Edit them from the TUI — `herdr plugin pane open … --entrypoint
config` opens the rules in `$EDITOR`, and the watcher hot-reloads on save (no
restart). See
**[`plugins/herdr-allow-once/README.md`](plugins/herdr-allow-once/README.md)**.

On **herdr 0.9.5+?** Update to **0.4.0+** — 0.9.5 runs one server per session
(each with its own socket, no global `herdr.sock`), which broke the old
single-socket watcher (`connect ENOENT …\herdr.sock`, auto-accept and badge
dead). 0.4.0's watcher discovers and polls every `sessions/<name>/herdr.sock`, so
one watcher covers all sessions and self-tracks them as they start or stop.
(0.3.2 also fixed a Windows install-cleanup lock, `Plugin cleanup deferred: …
os error 32`.)

Full plugin docs — config, local dev (`herdr plugin link`), safety:
**[`plugins/herdr-allow-once/README.md`](plugins/herdr-allow-once/README.md)**.

## Standalone wrapper (plain terminal)

For running `claude` **outside** herdr. Two mechanisms, use either or both:

| Path | What it is | Robust? | Covers |
|------|------------|---------|--------|
| **Hook** | A `PreToolUse` hook Claude Code runs itself. Returns `allow`/`deny`/`ask`. | Strong — official API, no screen-scraping. | Tool-permission prompts only. |
| **PTY** | `herdr` wraps `claude` in a pseudo-terminal, watches output, sends the keystroke. | Best-effort — parses the TUI. | Every prompt (trust folder, edits, tools). |

The hook is the reliable core; the PTY path catches prompts a hook can't see.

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
