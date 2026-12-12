#!/usr/bin/env bash
# fake-claude: render a REAL Claude-Code-style permission prompt into this pane,
# then block on stdin. When the watcher answers (sends "<n>" + Enter), read the
# choice, print a unique CONSUMED marker, and exit. Shapes mirror the detector
# fixtures in plugins/herdr-allow-once/src/detector.test.ts (REAL_COLLAPSED,
# BASH_LINES, EDIT) so the harness drives the real detection path.
set -u
SCENARIO="${1:-bash-allow}"
DASH='--------------------'   # dash run the detector treats as a separator

render() {
  case "$SCENARIO" in
    bash-allow)      # tool/Bash "npm install"  -> allow rule Bash(npm *)
      printf '%s\n' "Bash command" "$DASH" "npm install" "$DASH" \
        "Do you want to proceed?" "> 1. Yes" \
        "  2. Yes, and don't ask again for npm commands" \
        "  3. No, and tell Claude what to do (esc)" ;;
    bash-deny)       # tool/Bash "rm -rf ..."   -> deny rule Bash(rm *)
      printf '%s\n' "Bash command" "$DASH" "rm -rf /tmp/junk" "$DASH" \
        "Do you want to proceed?" "> 1. Yes" \
        "  2. Yes, and don't ask again for rm commands" \
        "  3. No, and tell Claude what to do (esc)" ;;
    bash-unmatched)  # tool/Bash "docker ps"    -> no rule -> defaultDecision ask -> skip
      printf '%s\n' "Bash command" "$DASH" "docker ps" "$DASH" \
        "Do you want to proceed?" "> 1. Yes" \
        "  2. Yes, and don't ask again for docker commands" \
        "  3. No, and tell Claude what to do (esc)" ;;
    ps-allow)        # collapsed single-line PowerShell (REAL_COLLAPSED) -> PowerShell(*)
      printf '%sPowerShell commandList files with sudo\n' "$DASH"
      printf '%ssudo Get-ChildItem -Force\n' "$DASH"
      printf '%sDo you want to proceed?> 1. Yes      2. Yes, and don'"'"'t ask again for: sudo Get-ChildItem -Force 3. No      tab to amend\n' "$DASH" ;;
    edit-allow)      # edit src/app.ts          -> allow rule Edit(src/*)
      printf '%s\n' "Edit file src/app.ts" \
        "Do you want to make this edit?> 1. Yes   2. Yes, allow all edits   3. No" ;;
    edit-ask)        # edit config/secret.env   -> ask rule Edit(*secret*) -> skip
      printf '%s\n' "Edit file config/secret.env" \
        "Do you want to make this edit?> 1. Yes   2. Yes, allow all edits   3. No" ;;
    decision-marked)   # non-Yes/No decision WITH caret marker. 0.4.0 has no
                       # acceptRecommended and no Yes/No options -> detector null -> left.
      printf '%s\n' "Do you want to proceed?" \
        "> 1. Keep local changes" "  2. Keep remote changes" "  3. Abort" ;;
    decision-unmarked) # same, no caret -> also left.
      printf '%s\n' "Do you want to proceed?" \
        "  1. Keep local changes" "  2. Keep remote changes" "  3. Abort" ;;
    *) echo "unknown scenario: $SCENARIO" >&2; exit 2 ;;
  esac
}

echo "FAKE_CLAUDE_READY scenario=$SCENARIO"
render
# Block until answered by a digit + Enter (the watcher sends "<n>" then Enter).
if IFS= read -r choice; then
  echo "CONSUMED scenario=$SCENARIO choice=${choice}"
else
  echo "CONSUMED scenario=$SCENARIO choice=EOF"
fi
