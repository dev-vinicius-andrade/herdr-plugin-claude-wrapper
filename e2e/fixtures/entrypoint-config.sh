#!/usr/bin/env bash
# config-server: stand-in for config.andradev.io (config-manager), the host
# inventory source of truth upstream of envmgr. Writes a hosts.json naming the
# child host, then stays up. The plugin never reads this — it is parent->child
# registration glue only. Stub; the real config-manager repo is separate.
set -euo pipefail
mkdir -p /inventory
cat > /inventory/hosts.json <<EOF
{
  "source": "config-manager-stub",
  "generated": "$(date -u +%FT%TZ)",
  "children": ["user-machine"]
}
EOF
echo "config-server: wrote inventory ->"
cat /inventory/hosts.json
echo "config-server: ready (stub for config.andradev.io)"
exec tail -f /dev/null
