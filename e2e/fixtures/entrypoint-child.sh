#!/usr/bin/env bash
# user-machine: the CHILD host. It does NOT hardcode its herdr session name — it
# fetches the host inventory from the REAL config-server over HTTP, finds its own
# entry (by $E2E_HOST), and starts that session. Its session-socket dir is on the
# shared child_sock volume so envmgr's watcher can reach it. The fake-claude
# panes run here.
set -euo pipefail
export XDG_CONFIG_HOME=/root/.config
HOST="${E2E_HOST:?E2E_HOST must be set to this child name in the inventory}"
CS_URL="${CONFIG_SERVER_URL:?CONFIG_SERVER_URL must be set}"
CS_APP="${CONFIG_APP:?CONFIG_APP must be set}"
CS_ENV="${CONFIG_ENV:?CONFIG_ENV must be set}"
INV_URL="$CS_URL/config/$CS_APP/$CS_ENV?format=json"

echo "user-machine: waiting for config-server ($CS_URL/health)"
for _ in $(seq 1 120); do curl -fsS -o /dev/null "$CS_URL/health" 2>/dev/null && break; sleep 0.5; done
curl -fsS -o /dev/null "$CS_URL/health" 2>/dev/null || { echo "user-machine: config-server never healthy"; exit 1; }

echo "user-machine: fetching inventory ($INV_URL)"
INV=$(curl -fsS "$INV_URL") || { echo "user-machine: inventory fetch failed"; exit 1; }
SESSION=$(printf '%s' "$INV" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const inv=JSON.parse(s);const me=(inv.children||[]).find(c=>c.name===process.env.E2E_HOST);if(!me){process.exit(1)}process.stdout.write(me.session)})') || { echo "user-machine: not listed in inventory as $HOST"; exit 1; }
echo "user-machine: config-server assigns me session '$SESSION'"

SOCK="/root/.config/herdr/sessions/$SESSION/herdr.sock"
mkdir -p "/root/.config/herdr/sessions/$SESSION"
herdr --session "$SESSION" server >/root/child-server.log 2>&1 &
for _ in $(seq 1 60); do [ -S "$SOCK" ] && break; sleep 0.25; done
if [ -S "$SOCK" ]; then
  echo "user-machine: child server up, session=$SESSION socket=$SOCK"
else
  echo "user-machine: child server FAILED to start"; cat /root/child-server.log; exit 1
fi
exec tail -f /dev/null
