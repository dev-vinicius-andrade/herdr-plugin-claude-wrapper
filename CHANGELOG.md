# Changelog

All notable changes to **herdr-allow-once**. Format follows
[Keep a Changelog](https://keepachangelog.com/); this project uses
[Semantic Versioning](https://semver.org/).

Each version also has its own file under [`changelog/`](changelog/).

## [0.10.3] — 2026-12-17
### Changed
- Answered count is per space — each badge (`● on ✓N`) and the panel show that
  space's own total; the panel also shows the grand total (`all:`).

→ [changelog/v0.10.3.md](changelog/v0.10.3.md)

## [0.10.2] — 2026-12-16
### Fixed
- `prefix+e` / `prefix+m` did nothing under fnm / nvm / volta — the keys now run a
  launcher written with node's full path.

→ [changelog/v0.10.2.md](changelog/v0.10.2.md)

## [0.10.1] — 2026-12-16
### Fixed
- Keybinds named in herdr's help — setup backfills the missing `description` that
  showed as "custom command".

→ [changelog/v0.10.1.md](changelog/v0.10.1.md)

## [0.10.0] — 2026-12-16
### Added
- Analyzer — records a prompt unanswered for 3 s with reason, risk and pane text;
  `prefix+m` opens the list.
- `autoLearn` (off by default) — analyzer can add the exact-command allow rule for
  a `safe` / `routine` prompt; never for unknown/risky, never a wildcard.

→ [changelog/v0.10.0.md](changelog/v0.10.0.md)

## [0.9.5] — 2026-12-16
### Fixed
- Prompts no longer left waiting after the first answer (answered again after
  1.5 s).
- Full path for diffs opened in the IDE (0.9.4 regression).

→ [changelog/v0.9.5.md](changelog/v0.9.5.md)

## [0.9.4] — 2026-12-16
### Fixed
- Edit / Write rules see the real file path (read from the prompt header, not the
  diff).

→ [changelog/v0.9.4.md](changelog/v0.9.4.md)

## [0.9.3] — 2026-12-16
### Fixed
- Real prompts were skipped as stale (0.9.1 regression).
- Rules match the command, not Claude's note under it.

→ [changelog/v0.9.3.md](changelog/v0.9.3.md)

## [0.9.2] — 2026-12-15
### Added
- `defaultAllow` (`["Read", "Edit"]`) — reads and edits flow even in whitelist
  mode.
### Changed
- Read / Write recognised — read matched as `Read(path)`, creation as `Write`.

→ [changelog/v0.9.2.md](changelog/v0.9.2.md)

## [0.9.1] — 2026-12-15
### Security
- Only live prompts are answered (pane re-read right before keys are sent).
- `acceptRecommended` narrowed — never on Yes/No prompts; needs an explicit
  `(recommended)` / `(default)` label; `acceptCaretDefault` restores the old
  caret behaviour.

→ [changelog/v0.9.1.md](changelog/v0.9.1.md)

## [0.9.0] — 2026-12-12
### Added
- Interactive config panel (no pattern-writing) — `prefix+e` turns prompts the
  watcher saw into allow / deny / ask rules; pick how broad from a generated menu.

→ [changelog/v0.9.0.md](changelog/v0.9.0.md)

## [0.8.0] — 2026-12-12
### Added
- Default keybinds — setup binds `prefix+a` (toggle) and `prefix+e` (panel).

→ [changelog/v0.8.0.md](changelog/v0.8.0.md)

## [0.7.0] — 2026-12-12
### Changed
- Per-space auto-accept toggle — `prefix+a` pauses the current space only.

→ [changelog/v0.7.0.md](changelog/v0.7.0.md)

## [0.6.0] — 2026-12-12
### Added
- Rules in `config.json` (Claude-Code syntax), `acceptRecommended`, a TUI rules
  editor, and hot reload.

→ [changelog/v0.6.0.md](changelog/v0.6.0.md)

## [0.4.0] — 2026-12-11
### Fixed
- Multi-session watcher — discovers and polls every `sessions/*/herdr.sock`
  (herdr 0.9.5 dropped the global socket).

→ [changelog/v0.4.0.md](changelog/v0.4.0.md)

## [0.3.2] — 2026-12-11
### Fixed
- Windows install-cleanup lock (`os error 32`).

→ [changelog/v0.3.2.md](changelog/v0.3.2.md)

## [0.2.2] — 2026-12-11
### Fixed
- Windows named-pipe transport — connect via `\\.\pipe\<path>` instead of the
  `.sock` file (`ENOTSOCK`).

→ [changelog/v0.2.2.md](changelog/v0.2.2.md)
