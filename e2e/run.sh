#!/usr/bin/env bash
# End-to-end test for the herdr-allow-once plugin.
#
# Brings up the 3-service stack (config-server -> envmgr -> user-machine), seeds
# real Claude-Code-style permission prompts in panes on BOTH the parent and the
# child, and asserts the single watcher answered them per the rules:
#   - allow rule / collapsed PS / edit  -> sends the "allow once" option, pane advances
#   - deny rule                         -> sends "No", pane advances
#   - ask rule / unmatched (defaultAsk) -> left untouched (no send)
#   - non-Yes/No decision prompt        -> left untouched (0.4.0 has no acceptRecommended)
#   - coverage across parent + child by the ONE watcher (multi-session/machine)
#   - the status action's `answered` count increments
#
# Usage:   e2e/run.sh
# Engine:  defaults to `docker-compose` (podman's provider shim, v5.5.0). Override:
#            COMPOSE="podman compose" e2e/run.sh
#            COMPOSE="docker compose" e2e/run.sh
#          KEEP_UP=1 leaves the stack running for inspection (no teardown).
set -u

# Git-bash on Windows rewrites `/root/...`-style args into Windows paths before
# handing them to the native compose/herdr exes. Disable that path mangling so
# in-container paths pass through verbatim. No-op on Linux/macOS.
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL='*'

# Run from the e2e dir and use a RELATIVE compose path: on Windows the compose
# binary is a native exe that cannot read a git-bash-style absolute path.
cd "$(dirname "$0")" || exit 1
COMPOSE_FILE="compose.yaml"
SSH_CTL=""; SSH_HOST=""

# Pick a working compose engine + API endpoint.
#   - $COMPOSE set              -> trust it as-is.
#   - $DOCKER_HOST set          -> docker-compose against that endpoint.
#   - podman default conn ssh://-> podman reached over ssh (e.g. Windows): the
#       compose provider's ssh can't use podman's identity key, so forward
#       podman's API socket to a local TCP with that key and aim compose there.
#   - otherwise                 -> `podman compose` (local Linux/macOS/npipe).
setup_engine() {
  if [ -n "${COMPOSE:-}" ]; then return; fi
  if [ -n "${DOCKER_HOST:-}" ]; then COMPOSE="docker-compose"; return; fi
  local line uri id rest uhp remsock user hostport host port lport
  line=$(podman system connection list --format '{{.Default}}'$'\t''{{.URI}}'$'\t''{{.Identity}}' 2>/dev/null | awk -F'\t' '$1=="true"{print;exit}')
  uri=$(printf '%s' "$line" | cut -f2)
  id=$(printf '%s' "$line" | cut -f3)
  case "$uri" in
    ssh://*)
      rest=${uri#ssh://}; uhp=${rest%%/*}; remsock=/${rest#*/}
      user=${uhp%%@*}; hostport=${uhp#*@}; host=${hostport%%:*}
      port=${hostport#*:}; [ "$port" = "$hostport" ] && port=22
      id=$(printf '%s' "$id" | tr '\\' '/')   # git-bash ssh needs forward slashes
      lport=48562
      SSH_CTL="/tmp/herdr-e2e-ssh-$$.ctl"; SSH_HOST="$user@$host"; rm -f "$SSH_CTL"
      echo "engine: podman over ssh; forwarding $user@$host:$port:$remsock -> tcp://127.0.0.1:$lport"
      # Self-daemonizing master connection (-f) with a control socket so teardown
      # can stop it cleanly with `ssh -O exit`. Robust in detached shells.
      ssh -M -S "$SSH_CTL" -fN -i "$id" \
        -o StrictHostKeyChecking=no -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes \
        -L 127.0.0.1:$lport:$remsock "$user@$host" -p "$port" 2>/tmp/herdr-e2e-ssh.log
      export DOCKER_HOST=tcp://127.0.0.1:$lport
      up=0
      for _ in $(seq 1 40); do
        curl -s --max-time 2 "http://127.0.0.1:$lport/_ping" 2>/dev/null | grep -q OK && { up=1; break; }
        sleep 0.5
      done
      if [ "$up" != 1 ]; then
        echo "FATAL: podman API not reachable on tcp://127.0.0.1:$lport"
        echo "ssh log:"; cat /tmp/herdr-e2e-ssh.log 2>/dev/null
        ssh -S "$SSH_CTL" -O exit "$SSH_HOST" 2>/dev/null
        exit 1
      fi
      COMPOSE="docker-compose"
      ;;
    *)
      COMPOSE="podman compose"
      ;;
  esac
}
setup_engine
echo "engine: COMPOSE='$COMPOSE' DOCKER_HOST='${DOCKER_HOST:-<unset>}'"
C=( $COMPOSE -f "$COMPOSE_FILE" )

pass=0; fail=0
ok()   { echo "  PASS  $1"; pass=$((pass+1)); }
bad()  { echo "  FAIL  $1"; fail=$((fail+1)); }
step() { echo; echo "== $* =="; }

# NB: </dev/null so `compose exec` never drains the stdin of a surrounding
# `while read` loop (it would otherwise swallow the remaining loop input).
cexec() { "${C[@]}" exec -T envmgr "$@" </dev/null; }

teardown() {
  if [ "${KEEP_UP:-0}" = "1" ]; then
    echo; echo "KEEP_UP=1 -> leaving stack up. Tear down with: $COMPOSE -f $COMPOSE_FILE down -v"
    return
  fi
  step "Teardown"
  "${C[@]}" down -v >/dev/null 2>&1 || true
  if [ -n "$SSH_CTL" ]; then ssh -S "$SSH_CTL" -O exit "$SSH_HOST" 2>/dev/null; rm -f "$SSH_CTL"; fi
}
trap teardown EXIT

# ---------------------------------------------------------------------------
step "Bring up stack ($COMPOSE)"
if ! "${C[@]}" up -d --build; then
  echo "FATAL: compose up failed"; exit 1
fi

step "Wait for envmgr to register children from config-server"
REG=""
for _ in $(seq 1 120); do
  REG=$(cexec cat /root/state/registered.json 2>/dev/null || true)
  printf '%s' "$REG" | grep -q '"session"' && break
  sleep 1
done
CHILD_SESSION=$(printf '%s' "$REG" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).children[0].session)}catch(e){process.stdout.write("")}})' 2>/dev/null)
if [ -z "$CHILD_SESSION" ]; then
  echo "FATAL: envmgr never registered a child from config-server. Diagnostics:"
  cexec cat /root/state/registered.json 2>/dev/null | tail -20
  cexec cat /root/parent-server.log 2>/dev/null | tail -20
  exit 1
fi
echo "config-server inventory -> envmgr registered child session '$CHILD_SESSION'"

# The registered set must equal what config-server actually serves (prove envmgr
# consumed the live inventory, not a baked-in list).
step "Registered children match config-server inventory"
# Fetch straight from config-server (authenticated, via the same helper the
# entrypoints use) INSIDE envmgr, where the config-server coordinates + creds
# live — so this host shell's set -u does not trip and auth is exercised here too.
INV=$(cexec bash /opt/e2e/cs-fetch-inventory.sh 2>/dev/null || true)
match=$(node -e '
  const reg=JSON.parse(process.argv[1]||"{}"), inv=JSON.parse(process.argv[2]||"{}");
  const norm=a=>(a||[]).map(c=>c.name+":"+c.session).sort().join(",");
  process.stdout.write(norm(reg.children)===norm(inv.children)&&(inv.children||[]).length>0?"yes":"no");
' "$REG" "$INV" 2>/dev/null)
if [ "$match" = yes ]; then
  ok "envmgr registered exactly config-server's children ($(printf '%s' "$INV" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).children.map(c=>c.name+"->"+c.session).join(", "))}catch(e){console.log("?")}})'))"
else
  bad "registered children != config-server inventory; registered=$REG inventory=$INV"
fi

step "Wait for watcher to see both sessions (parent, $CHILD_SESSION)"
ready=0
for _ in $(seq 1 120); do
  rt=$(cexec cat /root/state/runtime.json 2>/dev/null || true)
  if printf '%s' "$rt" | grep -q '"parent"' && printf '%s' "$rt" | grep -q "\"$CHILD_SESSION\""; then
    ready=1; break
  fi
  sleep 1
done
if [ "$ready" != 1 ]; then
  echo "FATAL: watcher never reported both sessions. Diagnostics:"
  cexec cat /root/state/watcher.out 2>/dev/null | tail -20
  cexec cat /root/state/herdr-allow-once.log 2>/dev/null | tail -20
  exit 1
fi
echo "watcher sees both sessions: $(printf '%s' "$rt" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).sessions.join(", "))}catch(e){console.log("?")}})' 2>/dev/null)"

# status BEFORE seeding (answered should be 0)
ANSWERED_BEFORE=$(cexec env HERDR_PLUGIN_STATE_DIR=/root/state HERDR_PLUGIN_CONFIG_DIR=/root/pconf \
  node /opt/plugin/dist/status.js 2>/dev/null | sed -n 's/.*answered:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)
echo "status answered (before): ${ANSWERED_BEFORE:-?}"

# ---------------------------------------------------------------------------
# Scenario table:  session  scenario  expect  optnum
#   session: "parent" is literal; "CHILD" is resolved to the session config-server
#            assigned the child (so the child set is never hardcoded here).
#   expect: allow|deny|skip|left ; optnum: option the watcher should send (sent cases)
#   decision-marked: a non-Yes/No prompt with a caret-marked option. 0.6.0's
#   detector now RECOGNISES it (0.4.0 did not), but with acceptRecommended off
#   (the shipped default) the watcher still leaves it -> logged skip, not sent.
#   decision-unmarked has no marker at all -> detector returns null -> no log.
SCENARIOS="
parent bash-allow      allow 1
parent edit-ask        skip  -
parent bash-unmatched  skip  -
parent decision-marked skip  -
CHILD  ps-allow        allow 1
CHILD  edit-allow      allow 1
CHILD  bash-deny       deny  3
CHILD  decision-unmarked left -
"

step "Seed scenarios"
SEEDFILE=$(mktemp)
printf '%s\n' "$SCENARIOS" | while read -r sess scen expect opt; do
  [ -n "${sess:-}" ] || continue
  [ "$sess" = CHILD ] && sess="$CHILD_SESSION"
  pane=$(cexec bash /opt/e2e/seed.sh "$sess" "$scen" 2>/dev/null)
  echo "$sess $scen $expect $opt $pane" >> "$SEEDFILE"
  echo "  seeded $sess/$scen -> pane $pane"
done

EXPECTED_ANSWERED=4   # bash-allow + ps-allow + edit-allow + bash-deny

step "Wait for watcher to process (expect $EXPECTED_ANSWERED answers)"
for _ in $(seq 1 40); do
  n=$(cexec cat /root/state/runtime.json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(String(JSON.parse(s).answered))}catch(e){process.stdout.write("0")}})' 2>/dev/null)
  [ "${n:-0}" -ge "$EXPECTED_ANSWERED" ] && break
  sleep 0.5
done
sleep 1   # let skip/left panes get at least one more poll (to prove they stay untouched)

LOG=$(cexec cat /root/state/herdr-allow-once.log 2>/dev/null)

# ---------------------------------------------------------------------------
step "Assertions"
while read -r sess scen expect opt pane; do
  [ -n "${sess:-}" ] || continue
  det=$(cexec herdr --session "$sess" pane read "$pane" --source detection --lines 30 2>/dev/null)
  sent_line=$(printf '%s' "$LOG" | grep "\"event\":\"sent\",\"session\":\"$sess\",\"pane\":\"$pane\"," || true)
  any_pane_log=$(printf '%s' "$LOG" | grep "\"session\":\"$sess\",\"pane\":\"$pane\"" || true)
  consumed=$(printf '%s' "$det" | grep "CONSUMED scenario=$scen" || true)

  case "$expect" in
    allow|deny)
      if printf '%s' "$sent_line" | grep -q "\"keys\":\[\"$opt\",\"enter\"\],\"action\":\"$expect\""; then
        ok "$sess/$scen: watcher sent option $opt action=$expect"
      else
        bad "$sess/$scen: expected sent opt $opt action $expect; log: ${sent_line:-<none>}"
      fi
      if [ -n "$consumed" ]; then ok "$sess/$scen: pane advanced ($(printf '%s' "$consumed" | tr -d '\r'))"
      else bad "$sess/$scen: pane did NOT advance (prompt not consumed)"; fi
      ;;
    skip)
      if [ -z "$sent_line" ]; then ok "$sess/$scen: no send (left to human)"
      else bad "$sess/$scen: unexpected send: $sent_line"; fi
      if printf '%s' "$any_pane_log" | grep -q '"action":"skip"'; then
        ok "$sess/$scen: logged decision=skip"
      else bad "$sess/$scen: expected a skip log entry; got: ${any_pane_log:-<none>}"; fi
      if [ -z "$consumed" ]; then ok "$sess/$scen: pane still blocked (not consumed)"
      else bad "$sess/$scen: pane was consumed but should have been left"; fi
      ;;
    left)
      if [ -z "$sent_line" ]; then ok "$sess/$scen: no send"
      else bad "$sess/$scen: unexpected send: $sent_line"; fi
      if [ -z "$any_pane_log" ]; then ok "$sess/$scen: detector ignored it (no log entry)"
      else bad "$sess/$scen: expected no log entry (undetected); got: $any_pane_log"; fi
      if [ -z "$consumed" ]; then ok "$sess/$scen: pane still blocked (not consumed)"
      else bad "$sess/$scen: pane was consumed but should have been left"; fi
      ;;
  esac
done < "$SEEDFILE"

step "Cross-machine coverage (one watcher, both hosts)"
if printf '%s' "$LOG" | grep -q '"event":"sent","session":"parent"' \
   && printf '%s' "$LOG" | grep -q "\"event\":\"sent\",\"session\":\"$CHILD_SESSION\""; then
  ok "single watcher answered prompts on BOTH parent and child ($CHILD_SESSION)"
else
  bad "watcher did not answer on both parent and child ($CHILD_SESSION)"
fi

step "status answered count incremented"
ANSWERED_AFTER=$(cexec env HERDR_PLUGIN_STATE_DIR=/root/state HERDR_PLUGIN_CONFIG_DIR=/root/pconf \
  node /opt/plugin/dist/status.js 2>/dev/null | sed -n 's/.*answered:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -1)
echo "status answered: before=${ANSWERED_BEFORE:-?} after=${ANSWERED_AFTER:-?}"
if [ "${ANSWERED_AFTER:-0}" -eq "$EXPECTED_ANSWERED" ] && [ "${ANSWERED_BEFORE:-0}" -lt "${ANSWERED_AFTER:-0}" ]; then
  ok "answered incremented ${ANSWERED_BEFORE:-0} -> ${ANSWERED_AFTER:-0} (= $EXPECTED_ANSWERED)"
else
  bad "answered expected $EXPECTED_ANSWERED and an increment; got before=${ANSWERED_BEFORE:-?} after=${ANSWERED_AFTER:-?}"
fi

rm -f "$SEEDFILE"

# ---------------------------------------------------------------------------
step "Summary"
echo "  passed: $pass    failed: $fail"
if [ "$fail" -eq 0 ]; then echo "  RESULT: PASS"; exit 0
else echo "  RESULT: FAIL"; exit 1; fi
