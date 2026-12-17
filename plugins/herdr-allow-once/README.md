# herdr-allow-once

A [herdr](https://herdr.dev) plugin. When a Claude Code agent running in a herdr
pane **blocks on a permission prompt**, this picks **"allow once"** for you,
driven by config and seeded from your `~/.claude/settings.json` so it still
refuses what you already deny.

Unlike the standalone wrapper in this repo's root, this is a real herdr plugin:
no PTY wrapping — it talks to herdr's socket API.

> Hitting a snag? See **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)** — auto-accept
> not working, `prefix+e`/`prefix+m` doing nothing under fnm/nvm, missing keybinds
> on a `plugin link` dev copy, prompts slipping through, and more.

## How it works

1. **Poll** `pane.list` (~600ms) across **all** panes (herdr's agent-status
   classification is unreliable for Claude, so we don't gate on it).
2. **Read** each pane's detection buffer: `pane.read --source detection`.
3. **Detect** the permission box and map its options (shared detector — collapsed
   TUI options, dash-delimited command, Yes/No mapping).
4. **Decide** via rules (deny > ask > allow; unmatched → `defaultDecision`).
5. **Answer** with `pane.send_keys <pane> <n> enter` — the "allow once" option.

Polling (not an event subscription) because `pane.agent_status_changed`
subscriptions are per-pane and connections are one-shot; polling covers every
pane and self-heals across herdr restarts.

A `[[startup]]` hook launches a single detached watcher (pidfile-guarded).

### Sessions (0.4.0)

herdr **0.9.5** runs one server **per session**, each with its own socket at
`<base>/sessions/<name>/herdr.sock`; there is no global `herdr.sock` anymore.
Each poll the watcher calls `discoverSockets()` — it scans
`<base>/sessions/*/herdr.sock` (plus an injected `HERDR_SOCKET_PATH`, and a
legacy single-socket fallback for pre-0.9.5 herdr) — and polls **all** of them.
So one watcher covers every session, and sessions that start or stop are picked
up or dropped automatically. The `status` action lists the reachable sessions.

Before 0.4.0 the watcher resolved a single socket once at startup and fell back
to the (now non-existent) global path on 0.9.5 — `connect ENOENT …\herdr.sock`,
`server: down`, nothing answered.

### Platform / transport

The watcher talks to each herdr socket it discovers:

- **Linux / macOS** — a Unix domain socket; connected by its path directly.
- **Windows** — herdr (Rust `interprocess`) exposes the socket as a **named pipe
  whose name is the full `.sock` path**, e.g. `\\.\pipe\C:\Users\you\AppData\
  Roaming\herdr\sessions\my-session\herdr.sock`. Node can't connect to the
  `.sock` file directly (`ENOTSOCK`), so `socketEndpoint()` prefixes `\\.\pipe\`
  on win32. Without this the watcher runs but reports `server: down` and answers
  nothing (fixed in 0.2.2).

## Install

```bash
herdr plugin install dev-vinicius-andrade/herdr-plugin-claude-wrapper/plugins/herdr-allow-once
```

That one command is the whole setup. herdr runs the `[[build]]` steps on install
(`npm ci`, `npm run build`, then `node dist/setup.js`; needs Node 18+), and the
setup step:

1. **binds `prefix+a`** to the toggle in your `config.toml` (skipped if that key
   is already bound to something else),
2. **adds the `$allow_once` sidebar badge** row (delete the row to hide it),
3. **starts the watcher** — using the node from your install shell, so it works
   even under fnm/nvm where the server can't find node (see below).

It's **enabled by default** (no enable step — the watcher answers unless paused),
and every `config.toml` edit is idempotent and backs up to `config.toml.bak-<ts>`
first. **Relaunch herdr once** (or `prefix + shift + r`) so the new keybinding and
sidebar badge load.

Re-run setup any time (e.g. after a `herdr plugin link` dev install, which skips
build): `herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.setup`.

The watcher also re-launches itself on every herdr **server** start via a
`[[startup]]` hook. Other watcher controls:

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.start    # idempotent
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.restart  # after a rebuild
```

### Windows + fnm / nvm (unstable node PATH)

**Install-time setup is unaffected** — it runs in your install shell, so under
fnm/nvm the watcher starts and the badge shows right after `herdr plugin install`.

The catch is only **later**: herdr's **server** spawns the `[[startup]]` hook and
any plugin **pane** with `node` resolved from the *server's* environment. Per-shell
version managers put node on a PATH that only exists inside an activated shell —
**fnm** uses `%LOCALAPPDATA%\fnm_multishells\<pid>_<ts>\node.exe` — so the server
can't find `node`. Symptoms: after a full herdr **server restart**, auto-start
doesn't re-run (badge goes absent) and `herdr plugin pane open … panel` fails with
`CreateProcessW … cannot find the file`. (Actions still work — they inherit your
shell's PATH.)

Pick one:

- **Simplest:** after a server restart, run `…restart` (or `…start`) from a shell
  where `node` works (fnm-activated). The sidebar badge then shows `● on`.

- **Auto-start + panel: put a stable node on the server's PATH.** fnm keeps a
  stable, version-independent node under its `aliases\default` (it repoints when
  you `fnm default <ver>`). Find and verify it:

  ```powershell
  fnm env --json                      # note "FNM_DIR"
  $nodeDir = "$env:LOCALAPPDATA\fnm\aliases\default"   # = <FNM_DIR>\aliases\default
  Test-Path "$nodeDir\node.exe"; & "$nodeDir\node.exe" --version   # confirm
  ```

  Add that dir to the **system** PATH so even an elevated herdr server sees it
  (admin PowerShell; reversible — it only appends one dir):

  ```powershell
  [Environment]::SetEnvironmentVariable('Path',
    [Environment]::GetEnvironmentVariable('Path','Machine') + ";$nodeDir", 'Machine')
  ```

  Restart the herdr server. `[[startup]]` and the panel pane now work.
  (nvm-for-Windows installs to a fixed `C:\nvm4w\nodejs` that's usually already
  on PATH, so it's typically unaffected.)

### Local development

```bash
cd plugins/herdr-allow-once
npm install && npm run build      # `plugin link` skips build — build yourself
herdr plugin link "$(pwd)"
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.status
```

To start the watcher without waiting for a session restore:
`HERDR_PLUGIN_ROOT="$(pwd)" node dist/startup.js`.

## Config

Lives in `herdr plugin config-dir dev-vinicius-andrade.herdr-allow-once` as
`config.json`. **Install scaffolds a starter file** (with an inline `_help`) if
you have none, so the rules are there to edit instead of hidden:

```jsonc
{
  "autoApprove": true,            // false = observe only, never answer
  "seedFromClaudeSettings": true, // merge ~/.claude/settings.json allow/deny/ask
  "claudeSettingsPath": null,
  "allow": [],                    // Claude rule syntax: "Bash(npm *)"
  "deny": [],                     // herdr-allow-once answers "No" to these
  "ask": [],                      // left for you — no keystroke
  "defaultDecision": "allow",     // unmatched prompt -> allow once
  "defaultAllow": ["Read", "Edit"], // allowed even in whitelist mode (below)
  "promptKinds": ["tool", "edit"],// also: "trust", "other"
  "approveUnparseable": false,
  "acceptRecommended": false,     // opt-in: accept the option labelled recommended (below)
  "acceptCaretDefault": false,    // with the above: also accept the cursor-marked option
  "requireLivePrompt": true,      // only answer a prompt that is the last thing in the pane
  "socketPath": null,
  "dryRun": false,
  "logFile": null,
  "showIndicator": true,          // per-workspace sidebar badge ($allow_once)
  "indicatorToken": "allow_once"  // token name to reference in sidebar rows
}
```

### Rules

A rule is `"Tool"` or `"Tool(glob)"`; the glob's only special char is `*` (any
run of chars, `/` included). The pattern is tested against the **command line**
(Bash/PowerShell) or the **file path** (Edit/Write/Read). Precedence, like Claude
Code: **deny > ask > allow > `defaultDecision`**. Examples:

```jsonc
{
  "defaultDecision": "allow",           // or "ask" for whitelist mode
  "allow": ["Bash(git *)", "Edit(*.md)"],
  "ask":   ["Edit(*.env)", "Bash(rm *)"],
  "deny":  ["Bash(rm -rf /*)"]
}
```

### Read and Edit are allowed by default

With `defaultDecision: "allow"` everything unmatched is accepted anyway. In
whitelist mode (`"ask"`), `defaultAllow` keeps the everyday tools flowing: file
reads and edits are still accepted, commands still wait for you. It has the
lowest precedence, so `ask: ["Edit(*.env)"]` or `deny: ["Read(*secret*)"]` still
stop those. Set `"defaultAllow": []` for a strict whitelist.

An `Edit` rule also covers file creation (the `Write` tool), as in Claude Code. A
prompt is only taken for a read or an edit when no command header sits above it
and the read prompt carries its own "allow reading from …" option; anything
ambiguous is treated as a command, which errs toward asking.

### Recommended-option fallback (0.6.0)

Some prompts aren't Yes/No — a multi-choice decision with options the Yes/No path
can't answer. With `acceptRecommended: true`, when an option carries a literal
`(recommended)` / `(default)` label the watcher sends that option. When **nothing
is labelled it declines** and leaves the prompt to you — it never guesses. Off by
default. It never applies to a Yes/No permission prompt, so it cannot approve a
command your rules left to you (whitelist mode stays a whitelist).

The `❯` caret alone is not a recommendation: it is where the cursor starts, on
the first option of every selector. To accept it anyway, also set
`acceptCaretDefault: true` — that answers every multi-choice question with its
first option, so opt in deliberately.

### Only live prompts are answered

The watcher scans every pane, not just Claude's, so prompt-like text can show up
anywhere: a `cat` of a log, an old transcript. A prompt is answered only while
it is still the selector waiting for input: under its options come their
wrapped text and hint lines, closed by the hint line (`Esc to cancel · …`) or a
separator rule. Whatever the TUI draws below that (status line, background-agent
list) is ignored. Text that is followed by something else instead, typically a
shell prompt right under the options, is stale and left alone, logged once as
`not_live`.

The check is lenient on purpose: wrongly calling a prompt stale would block
every real prompt, so a few unexplained lines before the closing hint are
tolerated, and a pane that prints a complete prompt, hint line included, still
passes. Right before sending, the pane is read again and the keys go out only
if the same prompt is still waiting (`changed_before_send` otherwise).

An answered prompt that is still on screen 1.5 s later is answered again
(`sent` with `repeat`): it is either a new, identical prompt queued right behind
the first, or one whose keys never landed. After 20 answers in a row to an
unchanged prompt the watcher logs `gave_up` and leaves it to you. If a real
prompt is ever skipped as stale, set `requireLivePrompt: false`.

### Analyzer: prompts that were not answered

When a prompt sits unanswered for 3 s, the watcher records it with the reason.
`prefix+m` opens the list (also under the config panel's menu):

| why | meaning |
| --- | --- |
| `no rule` | Nothing matched and the default is not allow. A rule fixes it. |
| `stale?`, `unseen`, `no yes`, `stuck` | Detection problem: the prompt should have been answered. Open it, press `v` for the pane text, and report it. |
| `choice` | Multi-choice prompt left to you (`acceptRecommended` / `acceptCaretDefault`). |
| `error` | Sending the keys failed. |

Prompts you asked to be asked about (an `ask` rule, the folder-trust prompt, a
paused space) are not listed.

Each entry gets a **risk** judged from the command text alone: `safe` (only
reads or prints: `ls`, `grep`, `git status` …), `routine` (the project's build /
test / lint / type-check), `risky` (deletes, overwrites, publishes, redirects
into a file) or `unknown` (anything not positively recognised, which is never
treated as safe). A chain is as risky as its worst part.

In the detail screen: `a` adds the suggested allow rule (the exact command, no
wildcard), `b` opens the rule builder for a broader, deny or ask rule, `v` shows
the pane text, `x` dismisses.

```jsonc
"analyzer": true,        // record unanswered prompts        (panel: m)
"captureMissed": true,   // keep their pane text, locally    (panel: c)
"autoLearn": "off"       // "off" | "safe" | "routine"       (panel: l)
```

**`autoLearn`** lets the analyzer add that allow rule by itself, at once, for an
unmatched prompt whose risk is within the chosen level, so the prompt is
answered on the next poll. It only matters in whitelist mode (with the default
`defaultDecision: "allow"` nothing is unmatched). It only ever adds the exact
command, never for `unknown` or `risky`, never for a command containing `*`.
Learned rules are ordinary rules: listed and removable under **Rules**.

The pane text of a missed prompt can contain code from that pane. It stays in
the plugin's state directory (`missed-prompts.json`, newest 30).

### Config panel — no pattern-writing (0.9.0)

Open the interactive panel in a herdr split pane:

```bash
herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint config
```

You never hand-write a rule. The watcher records every permission prompt it
sees (tool + exact target), and the panel turns any of them into a rule:

- **Recent prompts** — pick a prompt you've seen (e.g. `Edit docs/some_file.md`),
  press for **always allow / always deny / ask me / allow-once**, then choose how
  broad from a generated menu — e.g. for `git push origin main`:
  `Bash(git push origin main)` · `Bash(git push *)` · `Bash(git *)` · `Bash`.
  The matching rule is written for you.
- **Rules** — list your rules (seeded ones marked read-only); `x` removes one.
- **Add a custom rule** — for something not yet seen: pick a tool, a decision,
  then an optional glob. Still no regex.
- **Toggles** — auto-accept for this space (`t`) and `acceptRecommended` (`r`).

Keys: `↑↓`/`j`/`k` move, `enter` select, `esc` back, `q` quit. Every change
writes `config.json`, which the watcher **hot-reloads** within a poll (logs a
`config_reloaded` event) — no restart. To edit the raw file in `$VISUAL` /
`$EDITOR` instead, set `HERDR_ALLOW_ONCE_RAW_EDIT=1` before opening the pane.

**Install binds `prefix+e`** (panel) and **`prefix+m`** (missed prompts). Both
are `pane` keybinds that run a small launcher setup writes next to `config.json`
(`panel.cmd` on Windows, `panel.sh` elsewhere):

```toml
[[keys.command]]
key = "prefix+e"
type = "pane"
command = "/home/me/.config/herdr/plugins/config/dev-vinicius-andrade.herdr-allow-once/panel.sh"
description = "herdr-allow-once: rules and settings"
```

The launcher starts node by its full path. herdr runs a plugin pane with the
*server's* PATH, and under fnm / nvm / volta `node` is often not on it, so
`herdr plugin pane open … --entrypoint config` fails there with "cannot find the
file specified". Setup runs where node works and records where it is; the
launcher is rewritten on every update, its own path never changes. Keybinds
written by 0.10.1 or older (`type = "shell"`, `herdr plugin pane open …`) are
converted in place, keeping your key and description.

Load a changed keybind with `herdr server reload-config`. If a key is already
bound to something else, setup leaves it alone: bind another key to the same
command yourself.

## Safety

- `defaultDecision:"allow"` auto-approves anything not denied. The guardrail is
  your `deny`/`ask` lists (seeded from Claude settings). Keep them, and add
  `PowerShell(...)` deny rules — the default Claude deny list is Bash-only.
- Tighter: `defaultDecision:"ask"` + an explicit `allow` list, so only trusted
  actions auto-approve.
- `dryRun:true` logs decisions without sending keys — watch it first.

## Turn it on/off (live, per space) — 0.7.0

Three actions flip answering on/off **without restarting** the watcher — it reads
the state each poll:

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.toggle
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.enable
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.disable
```

**Scope is the current space** (workspace). herdr hands the action its
`HERDR_SESSION` + `HERDR_WORKSPACE_ID`, so `prefix+a` pauses only the space you
press it in — other spaces keep answering. State is keyed `<session>:<workspace>`
in `pause.json`. Invoked with no workspace context, the actions fall back to a
global switch (pauses every space). A pre-0.5.0 global `disabled` flag is honoured
as a global pause until the next toggle, then migrated into `pause.json`.

While a space is OFF the watcher keeps running and logging (as `paused`) but sends
no keys for that space.

**Install already binds `prefix+a`** to the toggle (herdr prefix, default
`ctrl+b`, then `a`). To use a different key, edit the block setup added to your
`config.toml`:

```toml
[[keys.command]]
key = "prefix+a"                 # herdr prefix + a
type = "plugin_action"
command = "dev-vinicius-andrade.herdr-allow-once.toggle"
description = "toggle herdr-allow-once (current space)"
```

## Is it active? (sidebar badge)

The watcher stamps a per-workspace badge you can see in the **Spaces** sidebar
without opening anything — so you know it's live before you start Claude. It's
pushed over the socket (no pane/process spawn), so it works even where the panel
below can't launch.

**Install adds this automatically.** The row setup writes to your `config.toml`:

```toml
[ui.sidebar.spaces]
rows = [["state_icon", "workspace", { token = "$allow_once", fg = "#a6e3a1" }], ["branch", "git_status"]]
```

To **hide** the badge, delete that row (or the `$allow_once` token from it). If you
already had a custom `[ui.sidebar.spaces]`, setup leaves it alone and tells you to
add the token yourself. After any sidebar change, relaunch herdr (or
`prefix + shift + r`). Each workspace shows:

- `● on` — active (adds `✓N` once it has answered N prompts)
- `○ off` — this space is paused (`disable`/`toggle` in that space)
- **nothing** — the watcher isn't running (badge self-clears ~3s after it stops)

Token name and on/off are configurable (`indicatorToken`, `showIndicator`; env
`HERDR_ALLOW_ONCE_NO_INDICATOR=1`).

## Live status panel

> **Note:** the panel is a pane herdr spawns with `node`. If node is on a
> per-shell/unstable PATH (e.g. **fnm**'s `fnm_multishells`) or herdr runs
> elevated, the server can't find `node` and the pane won't open
> (`CreateProcessW … cannot find the file`). The sidebar badge above has no such
> dependency — prefer it there.

A dockable pane shows state at a glance — **green border = ON, red = OFF**,
watcher health, answered count, and recent decisions (refreshes every second):

```bash
herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint panel
```

```
┌───────────────────────────────────────────┐
│ herdr-allow-once                            │
├───────────────────────────────────────────┤
│   ● ON    watcher: running (pid 371180)     │
│  answered: 1   last poll: 0s ago  server: up│
├───────────────────────────────────────────┤
│ recent decisions                            │
│  20:50:15 ✓ wW:p8  PowerShell sudo Get-Chi… │
└───────────────────────────────────────────┘
```

Bind a key to open it (it's a pane entrypoint, so run the CLI via `type="shell"`):

```toml
[[keys.command]]
key = "prefix+p"
type = "shell"
command = "herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint panel"
```

## Status & logs

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.status
```

Prints ON/OFF, watcher health, answered count, config, and recent decisions (read
back via `herdr plugin log list`). Full JSONL log:
`<state-dir>/herdr-allow-once.log` (state dir = `HERDR_PLUGIN_STATE_DIR`).

## Uninstall

```bash
herdr plugin unlink dev-vinicius-andrade.herdr-allow-once   # local
herdr plugin uninstall dev-vinicius-andrade.herdr-allow-once # installed
```

## Status

MVP. Detector unit-tested and verified on real Claude TUI bytes. Socket calls
verified against herdr 0.9.5 (protocol 22). The blocked→answer path is best-effort
on herdr's detection buffer; `dryRun` + the log let you confirm before trusting it.
