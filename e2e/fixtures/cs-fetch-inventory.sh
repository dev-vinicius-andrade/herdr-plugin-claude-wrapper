#!/usr/bin/env bash
# Logs into config-server (built-in Local auth: docs/local-auth.md) and prints
# the merged host-inventory JSON to stdout. Retries until config-server-web, the
# API behind it and auth are all up, so callers can use it as readiness too.
#
# Env: CONFIG_SERVER_URL (the web front), CONFIG_APP, CONFIG_ENV,
#      CONFIG_ADMIN_USER, CONFIG_ADMIN_PASS.
set -euo pipefail
: "${CONFIG_SERVER_URL:?}" "${CONFIG_APP:?}" "${CONFIG_ENV:?}" "${CONFIG_ADMIN_USER:?}" "${CONFIG_ADMIN_PASS:?}"

# Build the login body with node so odd characters in the password stay valid JSON.
BODY=$(node -e 'process.stdout.write(JSON.stringify({username:process.env.CONFIG_ADMIN_USER,password:process.env.CONFIG_ADMIN_PASS}))')

login() {
  curl -fsS -X POST "$CONFIG_SERVER_URL/api/auth/login" \
    -H 'Content-Type: application/json' --data "$BODY" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const t=JSON.parse(s).token;if(!t)process.exit(1);process.stdout.write(t)})'
}

TOKEN=""
for _ in $(seq 1 120); do
  if TOKEN=$(login 2>/dev/null) && [ -n "$TOKEN" ]; then break; fi
  TOKEN=""; sleep 0.5
done
[ -n "$TOKEN" ] || { echo "cs-fetch-inventory: could not authenticate to $CONFIG_SERVER_URL" >&2; exit 1; }

# Bearer token proves identity; the admin user carries config:admin so the read
# is authorized. Never put the token in the URL.
curl -fsS "$CONFIG_SERVER_URL/config/$CONFIG_APP/$CONFIG_ENV?format=json" \
  -H "Authorization: Bearer $TOKEN"
