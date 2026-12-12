# e2e — containerized test harness for `herdr-allow-once`

Proves the plugin actually auto-answers Claude-Code-style permission prompts across a
herdr install, with no human and no company PC. Runs under **podman** (6.1.4, via the
`docker-compose` v5.5.0 provider shim) or Docker.

## Run

```sh
e2e/run.sh
# or pick the engine explicitly:
COMPOSE="podman compose" e2e/run.sh
COMPOSE="docker compose" e2e/run.sh
# leave the stack up to poke at it:
KEEP_UP=1 e2e/run.sh
```

One command builds the image (downloads the pinned herdr binary, `npm ci && npm run build`
of the **local** plugin checkout), brings the stack up, seeds every scenario, asserts, then
tears everything down. Exit code is non-zero on any failed assertion.

## Topology

```
config-server-api ──▶ config-server ──(HTTP+auth)──▶ envmgr ──(child-sock)──▶ user-machine
 REAL API+Local auth   REAL web/nginx   GET /config    herdr PARENT + plugin   herdr CHILD
 serves host inventory  reverse proxy    with bearer    + the ONE watcher       (panes here)
```

config-server is the **real** config-manager (`config.andradev.io`) run as a normal local
deployment with its **built-in Local auth** (no Keycloak/OIDC): the plain
`ghcr.io/andradev-io/config-server-api` (Local auth, inventory baked at `/app/config-files`,
on port 7777) behind the real `ghcr.io/andradev-io/config-server-web` nginx front. Clients
talk to the web service (`config-server:8080`), which proxies `/api` and `/config` to the
API. Both `envmgr` and the child **authenticate** (`POST /api/auth/login` → bearer token)
then fetch the inventory (`GET /config/herdr-fleet/e2e`): the child learns which herdr
session to serve, and `envmgr` registers each declared child (waiting for its socket) before
the watcher covers it — the child set is driven by config-server, never hardcoded. See
[`FINDINGS.md`](FINDINGS.md) §3 for the Local-auth/port details and why the config is baked
into a thin image rather than bind-mounted.

The single watcher in `envmgr` covers the parent session **and** the child's session
because the child's session-socket dir is shared in over a named volume. See
[`FINDINGS.md`](FINDINGS.md) §2 for why this stands in for herdr's real SSH `--machine`
model (which the watcher, scanning only local sockets, cannot traverse).

## Scenarios (see `fixtures/fake-claude.sh`)

| session | scenario            | rule                 | expected                         |
|---------|---------------------|----------------------|----------------------------------|
| parent  | `bash-allow`        | `allow Bash(npm *)`  | send **1** (allow once), advance |
| parent  | `edit-ask`          | `ask Edit(*secret*)` | left untouched                   |
| parent  | `bash-unmatched`    | none → `defaultDecision:ask` | left untouched          |
| parent  | `decision-marked`   | — (non-Yes/No + `❯`) | detected (0.6.0) but left — `acceptRecommended` off |
| user    | `ps-allow`          | `allow PowerShell(*)`| send **1**, advance (collapsed shape) |
| user    | `edit-allow`        | `allow Edit(src/*)`  | send **1**, advance              |
| user    | `bash-deny`         | `deny Bash(rm *)`    | send **3** ("No"), advance       |
| user    | `decision-unmarked` | — (non-Yes/No)       | left                             |

Rules live in `fixtures/config.json`. Assertions check the watcher's
`herdr-allow-once.log` for `"event":"sent"` with the expected option, the `status`
action's `answered` count incrementing, and that each answered pane advanced past its
prompt (`CONSUMED` marker) while left/skip panes stayed blocked.

> **Note — `acceptRecommended`:** this harness builds against plugin **0.6.0** (current
> `main`), which added `acceptRecommended` and a detector that now recognises non-Yes/No
> decision prompts. The e2e `config.json` keeps `acceptRecommended` **off** (the shipped
> default): `decision-marked` is therefore *detected* but left (`skip`), and `bash-unmatched`
> still proves "unmatched → left to human". Turning `acceptRecommended` on is a **global**
> fallback that would auto-accept the caret-marked option of *any* unmatched prompt, so
> exercising it would need its own config/run. See `FINDINGS.md` §3.
