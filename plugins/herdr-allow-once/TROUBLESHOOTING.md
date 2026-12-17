# Troubleshooting — herdr-allow-once

Common questions and fixes. For install and full docs see the
[plugin README](README.md) and the [repo README](../../README.md).

First stop for anything live: open the **status panel** —
`herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint panel`
(or `prefix+e` → panel) — or run the status action:

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.status
```

It shows whether the watcher is running, which sessions it reaches, `server:
up/down`, and recent decisions.

---

## Auto-accept isn't working / no sidebar badge

Work through these in order:

1. **Is the watcher running?** The panel should say `watcher: running`. If it
   says `not started` or `stale/stopped`, start it:
   ```bash
   herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.restart
   ```
   Run it from a shell where `node` is on `PATH` (see the fnm/nvm note below).
2. **`server: down` or `connect ENOENT …\herdr.sock` in the log?** You're on
   herdr 0.9.5+, which runs **one server per session** (its own socket, no
   global `herdr.sock`). The old single-socket watcher can't see it. **Update
   the plugin to 0.4.0+** (`herdr plugin update dev-vinicius-andrade.herdr-allow-once --yes`);
   0.4.0+ discovers and polls every `sessions/<name>/herdr.sock`.
3. **Is the space paused?** `prefix+a` pauses auto-accept for the **current
   space only** (0.7.0); its badge then reads `○ off`. Press `prefix+a` again,
   or run the `enable` action.
4. **Relaunch herdr once after install** so the keybinding and badge load.
5. **`autoApprove: false`** in `config.json` keeps the watcher passive (it
   observes, never answers). Set it back to `true`.

The badge's `✓N` is that space's own answered count (per space from 0.10.3; a
single global total before that).

## `prefix+e` / `prefix+m` do nothing, or "cannot find the file specified"

herdr starts a plugin pane with the **server's** `PATH`, which under
**fnm / nvm / volta** often has no `node`, so opening the panel failed. 0.10.2
runs the keys through a launcher that setup writes with node's full path.

Fix: re-run setup, then reload herdr's config so the converted keybinds load:

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.setup
herdr server reload-config
```

Or put a stable `node` on the server's `PATH` (e.g. fnm's
`aliases\default`) — see the plugin README's "node on the server PATH" section.

## I ran `herdr plugin link` (dev) and the keybinds / badge never appeared

The build and setup steps run on a **GitHub install**, not on `herdr plugin
link`. For a linked dev copy, build and run setup yourself, then restart herdr:

```bash
cd plugins/herdr-allow-once && npm ci && npm run build
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.setup
```

`herdr config` has **no live reload** for keybindings — a change to
`config.toml` needs a herdr restart (or `herdr server reload-config` where
available) to take effect.

## A keybind shows as "custom command" under `prefix+?`

A binding written by an older version had no `description`. 0.10.1's setup adds
the missing description to the plugin's own bindings; re-run setup. A binding
you added yourself is left untouched — add a `description = "…"` line to it.

## A prompt slipped through — it wasn't answered

Open the **analyzer** list with `prefix+m` (0.10.0): every prompt left
unanswered for 3 s is recorded with the reason, a risk judgement, and the pane
text. From there you can add the exact allow rule or a broader one. Common
reasons:

- **No rule matched** and `defaultDecision` is `ask` (whitelist mode) — add an
  `allow` rule.
- **Detection problem** — the prompt wasn't the last thing in the pane, so it
  was treated as not live (0.9.1 safety). Prompt-like text earlier in the buffer
  (a `cat` of a log, an old transcript) is deliberately ignored.
- **Multi-choice** prompt with no Yes/No — only the opt-in `acceptRecommended`
  can answer it, and only when an option is marked `(recommended)` / `(default)`.

## It answered something I didn't want it to

Scope it with a rule — no pattern typing needed:

1. `prefix+e` opens the config panel → **Recent prompts** → pick the prompt →
   **deny** or **ask**, then choose how broad.
2. Or add a `deny` / `ask` rule to `config.json` directly.

Note: the deny list seeded from `~/.claude/settings.json` is **Bash-only** by
default — add your own `PowerShell(...)` deny rules on Windows.

## `Edit` / `Write` rules don't match the file

Fixed across 0.9.2–0.9.5: the path is read from the prompt's header (not guessed
from the diff), reads match as `Read(path)` and file creation as `Write`, and
the "Opened changes in <IDE>" layout gives rules the full path. Update to 0.9.5+
and write the rule against the real path, e.g. `Edit(*.env)`, `Edit(src/**)`.

## "Recent prompts" is empty in the panel

Nothing has been seen yet. Trigger a permission prompt in a Claude pane while the
watcher is running and reachable (`status` lists the sessions). The watcher
records each distinct prompt it sees to `recent-prompts.json`.

## Where is the config, and do edits need a restart?

`config.json` lives under herdr's plugin config dir
(`%APPDATA%\herdr\plugins\config\<plugin-id>\config.json` on Windows; herdr sets
`HERDR_PLUGIN_CONFIG_DIR`). The watcher **hot-reloads** it within a poll when the
mtime changes — no restart. To edit the raw file in `$EDITOR` instead of the
panel, set `HERDR_ALLOW_ONCE_RAW_EDIT=1` before opening the `config` pane.

## It doesn't answer prompts on a remote (SSH `--machine`) child

By design. The watcher scans only **local** `sessions/*/herdr.sock`. herdr's
multi-machine model gives each machine its own socket and does not aggregate
child panes into a central socket, so one watcher can't cover an SSH-registered
child. Run the plugin on that machine instead.

## I'm not using herdr — can I still use this?

Yes. The repo root ships a **standalone wrapper + hook** for plain terminals:
a `PreToolUse` hook (reliable, official API) and a PTY wrapper (best-effort,
parses the TUI). See the [repo README](../../README.md#standalone-wrapper-plain-terminal).
Run it with `--dry-run --log herdr.log` first to confirm detection before it
answers anything.
