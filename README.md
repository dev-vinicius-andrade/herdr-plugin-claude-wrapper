<div align="center">

<a href="https://buymeacoffee.com/andradev.io"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buymeacoffee&logoColor=black" alt="Buy Me a Coffee"></a>

If you support my work and want to keep me motivated to continue developing useful open source tools, consider [buying me a coffee](https://buymeacoffee.com/andradev.io) and also leave a GitHub star. ⭐

</div>

# herdr

Liked the project? **Support us** ☕

<a href="https://buymeacoffee.com/andradev.io" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="48" width="200"></a>

[![CI](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-vinicius-andrade/herdr-plugin-claude-wrapper/actions/workflows/ci.yml)

Auto-answer Claude Code permission prompts with **"allow once"** — so an agent in
**accept-edits** mode stops interrupting you for every command, MCP call or action
outside the edit allowlist. Driven by config and seeded from your
`~/.claude/settings.json`, so it still refuses what you already deny.

🛟 **[Troubleshooting](plugins/herdr-allow-once/TROUBLESHOOTING.md)**

Two ways to run it:

| Use it as | When |
|-----------|------|
| **[herdr plugin](plugins/herdr-allow-once)** (recommended) | You run `claude` inside [herdr](https://herdr.dev) panes. Talks to herdr's socket API — no PTY wrapping. |
| **Standalone wrapper + hook** | You run `claude` in a plain terminal, outside herdr. |

## herdr plugin — install (v0.10.3)

**Latest (0.10.3):** the answered count is now **per space** — each space's badge
(`● on ✓N`) and the status panel show how many prompts *that space* answered, plus
a grand total (`all:`).

📜 **Full version history: [CHANGELOG.md](CHANGELOG.md)** — per-version notes live
under [`changelog/`](changelog/) (one `vX.Y.Z.md` each).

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
