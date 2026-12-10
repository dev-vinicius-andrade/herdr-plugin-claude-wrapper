# herdr-allow-once

A [herdr](https://herdr.dev) plugin. When a Claude Code agent running in a herdr
pane **blocks on a permission prompt**, this picks **"allow once"** for you,
driven by config and seeded from your `~/.claude/settings.json` so it still
refuses what you already deny.

Unlike the standalone wrapper in this repo's root, this is a real herdr plugin:
no PTY wrapping — it talks to herdr's socket API.

## How it works

1. **Poll** `pane.list` (~600ms) for any pane whose `agent_status` is `blocked`.
2. **Read** that pane's detection buffer: `pane.read --source detection`.
3. **Detect** the permission box and map its options (shared detector — collapsed
   TUI options, dash-delimited command, Yes/No mapping).
4. **Decide** via rules (deny > ask > allow; unmatched → `defaultDecision`).
5. **Answer** with `pane.send_keys <pane> <n> enter` — the "allow once" option.

Polling (not an event subscription) because `pane.agent_status_changed`
subscriptions are per-pane and connections are one-shot; polling covers every
pane and self-heals across herdr restarts.

A `[[startup]]` hook launches a single detached watcher (pidfile-guarded).

## Install

```bash
herdr plugin install dev-vinicius-andrade/herdr-plugin-claude-wrapper/plugins/herdr-allow-once
```

herdr runs the `[[build]]` steps (`npm ci`, `npm run build`) on install. Needs
Node 18+. The watcher auto-starts on the next herdr session restore.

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
`config.json`:

```jsonc
{
  "autoApprove": true,            // false = observe only, never answer
  "seedFromClaudeSettings": true, // merge ~/.claude/settings.json allow/deny/ask
  "claudeSettingsPath": null,
  "allow": [],                    // Claude rule syntax: "Bash(npm *)"
  "deny": [],                     // herdr-allow-once answers "No" to these
  "ask": [],                      // left for you — no keystroke
  "defaultDecision": "allow",     // unmatched prompt -> allow once
  "promptKinds": ["tool", "edit"],// also: "trust", "other"
  "approveUnparseable": false,
  "socketPath": null,
  "dryRun": false,
  "logFile": null
}
```

Env quick-toggles: `HERDR_ALLOW_ONCE_DRYRUN=1`, `HERDR_ALLOW_ONCE_DISABLE=1`,
`HERDR_ALLOW_ONCE_DEFAULT=ask`, `HERDR_ALLOW_ONCE_POLL_MS=600`.

## Safety

- `defaultDecision:"allow"` auto-approves anything not denied. The guardrail is
  your `deny`/`ask` lists (seeded from Claude settings). Keep them, and add
  `PowerShell(...)` deny rules — the default Claude deny list is Bash-only.
- Tighter: `defaultDecision:"ask"` + an explicit `allow` list, so only trusted
  actions auto-approve.
- `dryRun:true` logs decisions without sending keys — watch it first.

## Status & logs

```bash
herdr plugin action invoke dev-vinicius-andrade.herdr-allow-once.status
```

Shows watcher state, config, and recent decisions. Full JSONL log:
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
