#!/usr/bin/env bash
# envmgr: the PARENT. Runs its own herdr server (session "parent"), reads the
# config-server inventory, waits for the child's shared socket, links the LOCAL
# plugin, and starts the single watcher. The watcher's discoverSockets() sees
# BOTH sessions/parent (local) and sessions/user (child, via shared volume), so
# one watcher covers both "machines".
set -euo pipefail
export XDG_CONFIG_HOME=/root/.config
STATE=/root/state
CONF=/root/pconf
PLUGIN=/opt/plugin
PARENT_SOCK=/root/.config/herdr/sessions/parent/herdr.sock
CHILD_SOCK=/root/.config/herdr/sessions/user/herdr.sock

mkdir -p "$STATE" "$CONF" /root/.config/herdr/sessions/parent
cp /opt/e2e/config.json "$CONF/config.json"

echo "envmgr: starting herdr PARENT server (session parent)"
herdr --session parent server >/root/parent-server.log 2>&1 &
for _ in $(seq 1 60); do [ -S "$PARENT_SOCK" ] && break; sleep 0.25; done
[ -S "$PARENT_SOCK" ] || { echo "envmgr: parent server FAILED"; cat /root/parent-server.log; exit 1; }
echo "envmgr: parent server up"

echo "envmgr: reading inventory from config-server"
for _ in $(seq 1 60); do [ -f /inventory/hosts.json ] && break; sleep 0.25; done
if [ -f /inventory/hosts.json ]; then
  cat /inventory/hosts.json
else
  echo "envmgr: WARNING inventory not found (config-server down?)"
fi

echo "envmgr: waiting for child socket (shared volume) $CHILD_SOCK"
for _ in $(seq 1 120); do [ -S "$CHILD_SOCK" ] && break; sleep 0.25; done
[ -S "$CHILD_SOCK" ] || { echo "envmgr: child socket not visible"; exit 1; }
echo "envmgr: child socket visible -> one watcher will cover parent + user"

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
