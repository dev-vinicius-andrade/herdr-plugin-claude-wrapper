#!/usr/bin/env bash
# envmgr: the PARENT. Runs its own herdr server (session "parent"), then fetches
# the host inventory from the REAL config-server over HTTP and REGISTERS each
# child it declares: for every child it waits for that child's session socket
# (shared in over the child_sock volume) and records it in registered.json. The
# single watcher then covers the parent session plus every registered child
# session — the child set comes from config-server, not from a hardcoded list.
set -euo pipefail
export XDG_CONFIG_HOME=/root/.config
STATE=/root/state
CONF=/root/pconf
PLUGIN=/opt/plugin
PARENT_SOCK=/root/.config/herdr/sessions/parent/herdr.sock
: "${CONFIG_SERVER_URL:?CONFIG_SERVER_URL must be set}"

mkdir -p "$STATE" "$CONF" /root/.config/herdr/sessions/parent
cp /opt/e2e/config.json "$CONF/config.json"

echo "envmgr: starting herdr PARENT server (session parent)"
herdr --session parent server >/root/parent-server.log 2>&1 &
for _ in $(seq 1 60); do [ -S "$PARENT_SOCK" ] && break; sleep 0.25; done
[ -S "$PARENT_SOCK" ] || { echo "envmgr: parent server FAILED"; cat /root/parent-server.log; exit 1; }
echo "envmgr: parent server up"

# Authenticate to config-server (Local auth) and fetch the inventory. The helper
# retries until web + API + auth are all up, so it doubles as a readiness gate.
echo "envmgr: authenticating + fetching inventory from config-server ($CONFIG_SERVER_URL)"
INV=$(bash /opt/e2e/cs-fetch-inventory.sh) || { echo "envmgr: inventory fetch failed"; exit 1; }
printf '%s\n' "$INV"

# Register every child the inventory declares: wait for its socket, record it.
# This is the parent<-config-manager host handoff, modelled over shared sockets.
# register-children.js reads the inventory on stdin and writes registered.json.
echo "envmgr: registering children from config-server inventory"
printf '%s' "$INV" | HERDR_PLUGIN_STATE_DIR="$STATE" node /opt/e2e/register-children.js

echo "envmgr: linking LOCAL plugin"
herdr --session parent plugin link "$PLUGIN" >/root/plugin-link.log 2>&1 || true
herdr --session parent plugin list --json 2>/dev/null | node -e \
  'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const p=(j.result.plugins||[]).map(x=>x.plugin_id+"@"+x.version);console.log("envmgr: plugins linked:",p.join(",")||"(none)")}catch(e){console.log("envmgr: plugin list parse failed")}})'

echo "envmgr: starting watcher (local dist/watcher.js, as startup.js would)"
HERDR_PLUGIN_ROOT="$PLUGIN" \
HERDR_PLUGIN_STATE_DIR="$STATE" \
HERDR_PLUGIN_CONFIG_DIR="$CONF" \
HERDR_ALLOW_ONCE_POLL_MS="${HERDR_ALLOW_ONCE_POLL_MS:-400}" \
XDG_CONFIG_HOME=/root/.config \
  nohup node "$PLUGIN/dist/watcher.js" >"$STATE/watcher.out" 2>&1 &
echo $! > "$STATE/watcher.pid"

for _ in $(seq 1 40); do grep -q '"event":"start"' "$STATE/herdr-allow-once.log" 2>/dev/null && break; sleep 0.25; done
echo "envmgr: READY (watcher pid $(cat "$STATE/watcher.pid"))"
exec tail -f /dev/null
