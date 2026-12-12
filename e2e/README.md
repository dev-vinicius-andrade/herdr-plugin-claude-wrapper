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
config-server ──(HTTP GET /config)──▶ envmgr ──(child-sock vol)──▶ user-machine
  REAL config.andradev.io             herdr PARENT + plugin        herdr CHILD
  serves host inventory               + the ONE watcher            (panes run here)
```

`config-server` is the **real** config-manager (`ghcr.io/andradev-io/config-server-api-demo`)
run in Development mode (no OIDC) on port 7777, serving the host inventory as the app
`herdr-fleet` (`GET /config/herdr-fleet/e2e?format=json`). Both `envmgr` and the child
fetch it over HTTP: the child learns which herdr session to serve, and `envmgr` registers
each declared child (waiting for its socket) before the watcher covers it — the child set
is driven by config-server, never hardcoded. See [`FINDINGS.md`](FINDINGS.md) §3 for the
no-auth/port details and why the config is baked into a thin image rather than bind-mounted.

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
| parent  | `decision-marked`   | — (non-Yes/No + `❯`) | left (no `acceptRecommended` in 0.4.0) |
| user    | `ps-allow`          | `allow PowerShell(*)`| send **1**, advance (collapsed shape) |
| user    | `edit-allow`        | `allow Edit(src/*)`  | send **1**, advance              |
| user    | `bash-deny`         | `deny Bash(rm *)`    | send **3** ("No"), advance       |
| user    | `decision-unmarked` | — (non-Yes/No)       | left                             |

Rules live in `fixtures/config.json`. Assertions check the watcher's
`herdr-allow-once.log` for `"event":"sent"` with the expected option, the `status`
action's `answered` count incrementing, and that each answered pane advanced past its
prompt (`CONSUMED` marker) while left/skip panes stayed blocked.

> **Note — `acceptRecommended`:** this branch is plugin **0.4.0**, which has no
> `acceptRecommended` feature; the detector only recognizes Yes/No prompts. The two
> `decision-*` scenarios therefore assert the real 0.4.0 behavior (left untouched) and are
> ready to flip to "send the `❯`-marked option" once such a build lands. See `FINDINGS.md`.
