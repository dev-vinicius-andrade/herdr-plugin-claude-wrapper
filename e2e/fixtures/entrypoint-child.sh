#!/usr/bin/env bash
# user-machine: the CHILD host. Runs a headless herdr server for session "user";
# its session-socket dir is on the shared child_sock volume so envmgr's watcher
# can reach it. The fake-claude processes physically run in THIS container.
set -euo pipefail
export XDG_CONFIG_HOME=/root/.config
SOCK=/root/.config/herdr/sessions/user/herdr.sock
mkdir -p /root/.config/herdr/sessions/user

echo "user-machine: starting herdr child server (session user)"
herdr --session user server >/root/child-server.log 2>&1 &

for _ in $(seq 1 60); do [ -S "$SOCK" ] && break; sleep 0.25; done
if [ -S "$SOCK" ]; then
  echo "user-machine: child server up, socket=$SOCK"
else
  echo "user-machine: child server FAILED to start"; cat /root/child-server.log; exit 1
fi
exec tail -f /dev/null
