#!/usr/bin/env bash
# Seed one scenario: create a fresh workspace in <session>, launch fake-claude in
# its root pane, and print the pane id (so run.sh can read that pane back later).
# Runs inside envmgr; targets either the local "parent" session or the child
# "user" session over the shared socket.
set -euo pipefail
SESSION="$1"; SCENARIO="$2"
export XDG_CONFIG_HOME=/root/.config

WS=$(herdr --session "$SESSION" workspace create 2>/dev/null)
PANE=$(printf '%s' "$WS" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);process.stdout.write(j.result.root_pane.pane_id)})')
[ -n "$PANE" ] || { echo "seed: no pane id for $SESSION/$SCENARIO" >&2; exit 1; }

herdr --session "$SESSION" pane run "$PANE" "bash /opt/e2e/fake-claude.sh $SCENARIO" >/dev/null 2>&1
printf '%s' "$PANE"
