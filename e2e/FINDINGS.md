# e2e spike findings

What the containerized spike established before the compose harness was written.
All runs used **podman 6.1.4** (linux/amd64 backend) on the author's Windows host.

## herdr version used

- Asset: `herdr-linux-x86_64` from GitHub release
  `herdrdev/herdr` tag `preview-2026-12-05-47171967debc`
  → reports `herdr 0.9.5-preview.2026-12-05-47171967debc`.
- Picked to match the company PC ("BRVIAND2", herdr 0.9.5) that first exercised the
  one-server-per-session model. The stable `v0.9.5` asset has the same name and should
  behave identically; pin it via the `HERDR_REF`/`HERDR_ASSET` build args if preferred.
- The binary is a **static-pie ELF** (no shared-lib deps) — drops into any glibc or
  musl base image unchanged.

## 1. Can herdr run headless in a container? YES

- `herdr server` (bare, no subcommand) **is** the headless daemon — it blocks and
  serves; it does not print help. (`herdr server --help` lists `stop`/`reload-config`.)
- `herdr --session <name> server` runs a headless server **for that named session**,
  with no TTY and no attach. It prints a "did you mean the TUI?" hint but serves fine.
- A whole workspace → pane → command → read cycle works over the CLI with no human:

  ```sh
  export XDG_CONFIG_HOME=/root/.config
  herdr --session s1 server &                                   # headless daemon
  # socket appears at $XDG_CONFIG_HOME/herdr/sessions/s1/herdr.sock
  herdr --session s1 workspace create                           # -> .result.root_pane.pane_id = w1:p1
  herdr --session s1 pane run w1:p1 'echo HELLO'                 # run a command in the pane
  herdr --session s1 pane read w1:p1 --source detection --lines 40   # the detection buffer
  herdr --session s1 pane send-keys w1:p1 1 enter               # answer a prompt
  herdr --session s1 server stop
  ```

- `pane read --source detection` returns the exact plain-text bottom buffer the plugin
  watcher reads over the socket (methods `pane.read` source=detection strip_ansi, and
  `pane.send_keys`). So a pane running a fake-"claude" that prints a real prompt shape is
  enough to drive the whole plugin path.
- There is **no `herdr session create`**. Sessions come into being by being named
  (`herdr --session <name> server`, or TUI attach). `herdr session list --json` shows
  the default session (legacy global `~/.config/herdr/herdr.sock`) plus every named one.

## 2. Multi-machine socket model — DECISIVE, and it contradicts the naive 3-service plan

herdr's `--skill` output and the CLI are explicit:

> "IDs and live agent names are **scoped to one server**. Two saved SSH machines can both
>  have `w1:p1`… Selecting a machine in the TUI does not retarget commands… To control a
>  saved SSH machine, use `herdr --machine <label-or-id> …` for discovery and every later
>  command."

So herdr multiplexes machines at the **CLI/SSH layer**: `herdr --machine X …` opens an
SSH-forwarded connection to **that machine's own server socket**. A remote node's panes
do **not** appear on the central/parent server's socket. There is no socket aggregation.

The plugin watcher, by contrast, only ever scans **local** sockets:
`discoverSockets()` reads `<XDG>/herdr/sessions/*/herdr.sock` (see
`plugins/herdr-allow-once/src/herdr.ts`). It does no SSH forwarding and no `--machine`.

**Consequence:** a single watcher on the parent/`envmgr` host **cannot** see panes living
on an SSH-registered child machine. The imagined "one central watcher covers every node
over SSH" topology does **not** work with the plugin as written — it would need one
watcher per machine, or a code change to forward over `--machine`. **Not patched** (task
said report, don't patch).

### What actually gives one watcher multi-"machine" coverage

A herdr server exposes its session socket as an ordinary AF_UNIX file under its session
dir. If a second container's session dir is made visible on the watcher host's
filesystem, `discoverSockets()` finds it like a local session and the one watcher covers
it. Verified: **cross-container AF_UNIX over a shared podman named volume works** — a
"client" container connected to a "server" container's `herdr.sock` on a shared volume and
got a valid `pane.list`, and `pane read --source detection` returned the server
container's pane text. (This needs a **named volume** — the socket lives on the WSL VM's
native fs; a Windows **bind** mount cannot carry an AF_UNIX socket.)

So the harness keeps the 3-service shape but wires the child's session-socket dir into the
parent via a shared named volume instead of SSH. This is a **test-fixture shortcut**, not
how real herdr machines talk; it is the only way the plugin-as-written gets one watcher
over two "machines". Wiring the real SSH `--machine` path (and a per-machine watcher) is a
follow-up.

## 3. Plugin build + link in-container — YES

- Container needs `node` (18+; used 22), `git`, and the `herdr` binary. `node:22-bookworm`
  has node + git; herdr is dropped in.
- `npm ci && npm run build` builds `dist/` from the local checkout cleanly in-container.
- `herdr --session <s> plugin link /opt/plugin` registers the **local** checkout (not the
  published GitHub copy) — `source.kind = "local"`, and `plugin list --json` shows all
  actions/panes/startup. `plugin link` does **not** run the `[[build]]` steps (per the
  manifest comment), so the image builds `dist/` first, then links.
- The watcher is started exactly as the plugin's `startup.js` would:
  `node dist/watcher.js` with `HERDR_PLUGIN_ROOT`, `HERDR_PLUGIN_STATE_DIR`,
  `HERDR_PLUGIN_CONFIG_DIR` (and `XDG_CONFIG_HOME`) set. The harness drives it this way so
  it controls the state dir (log + runtime.json) for assertions; this runs the same local
  `dist/watcher.js` the plugin would spawn. End-to-end mini-run confirmed: watcher read the
  seeded prompt over the socket, logged `"event":"sent" keys ["1","enter"] action allow`,
  `runtime.json answered=1`, and the fake-claude pane advanced past the prompt.

## Branch reality vs. the brief: `acceptRecommended` is NOT in this branch

The brief asked for an `acceptRecommended` scenario (accept the TUI's `❯`-marked default on
a non-Yes/No decision prompt). **This branch is plugin 0.4.0 and has no such feature** —
grep of `src/` finds `❯` only in a test fixture; there is no `acceptRecommended` config
field, and the detector only recognizes Yes/No prompts (it requires a
`Do you want to/trust` question **and** `N. Yes`/`N. No` option anchors). A non-Yes/No
decision prompt — with or without a `❯` marker — parses to zero allow/deny options, so the
detector returns `null` and the watcher never touches it.

The config.json rule file (allow/deny/ask, `Tool(glob)`, precedence deny>ask>allow>default)
**is** present in 0.4.0 (`src/config.ts`, `src/rules.ts`).

So the harness's decision-prompt scenarios assert the **actual 0.4.0 behavior — left
untouched** — and are structured so they can be flipped to assert a sent answer once an
`acceptRecommended`-capable build lands. This is a real gap vs. the brief, reported, not
patched.

## config-server integration (the REAL config.andradev.io)

`config-server` is the user's actual **config-manager** (`config.andradev.io`,
`github.com/andradev-io/config-server`): a .NET config server that serves one merged
config per app/environment over HTTP (`GET /config/<app>/<env>?format=json|yaml|env`). It
is the host-inventory source of truth **upstream** of `envmgr`, and is **not** in the
plugin's decision path — the watcher never reads it.

The harness runs the **real published images** as a normal local deployment with
config-server's **built-in Local auth** ([`docs/local-auth.md`](https://github.com/andradev-io/config-server/blob/main/docs/local-auth.md)) —
no Keycloak/OIDC, no external identity provider:

- **`config-server-api`** (`ghcr.io/andradev-io/config-server-api`, the plain API — not the
  demo image): `Auth__Mode=Local` + `Auth__Local__AdminUsername/AdminPassword` (≥10 chars).
  First start creates the admin. Serves the host inventory as the config app `herdr-fleet`,
  baked into `/app/config-files` (the default `ConfigSource:Path`) via a thin image
  (`e2e/Dockerfile.configsrv`): `default.yaml` (the inventory) + `e2e.json` (the env
  override — the API 404s unless BOTH a default and an env override exist). We bake rather
  than bind-mount because compose may target a remote podman engine that cannot see the host
  filesystem.
- **`config-server-web`** (`ghcr.io/andradev-io/config-server-web`): the real nginx
  front/UI, `API_UPSTREAM=config-server-api:7777`. It proxies `/api` and `/config` to the
  API; clients talk to **this** (`http://config-server:8080`), exactly like a real deploy.
- **Port 7777** for the API, not the image default 8080: under this podman/WSL netns the
  .NET app double-binds and fails with `address already in use` on both 8080 and 5000 (a
  fresh, isolated container still clashes — the image sets BOTH `ASPNETCORE_HTTP_PORTS=8080`
  and `ASPNETCORE_URLS=:8080`). Port 7777 binds cleanly, so the entrypoint does
  `unset ASPNETCORE_HTTP_PORTS; export ASPNETCORE_URLS=http://0.0.0.0:7777`.

The inventory is a normal config value:

```yaml
# herdr-fleet/default.yaml
children:
  - name: user-machine
    session: user
```

Both `envmgr` and the child **authenticate and consume it over HTTP**
(`e2e/fixtures/cs-fetch-inventory.sh`: `POST /api/auth/login` → bearer token →
`GET /config/herdr-fleet/e2e`, through the web proxy): the child (keyed by its `$E2E_HOST`)
learns which herdr session to serve; `envmgr` learns which children to cover, waits for each
declared child's session socket, and writes `registered.json`. `run.sh` reads the child
session from `registered.json` (never hardcoded) and asserts the registered set equals what
config-server actually serves (via the same authenticated helper). The login retry loop also
serves as the readiness gate for web + API + auth. The one static coupling that remains is
the `child_sock` volume mount path in compose (`sessions/user`), which must match the session
name the inventory assigns — documented in compose.yaml.

**Note — `acceptRecommended` / `decision-marked` on 0.6.0:** this harness now builds against
plugin 0.6.0 (current `main`), which added `acceptRecommended` and a detector that recognises
non-Yes/No decision prompts. With `acceptRecommended` **off** (the shipped default in the
e2e `config.json`), the `decision-marked` scenario is now *detected* and logged as `skip`
(0.4.0 left it undetected). We keep `acceptRecommended` off so the `bash-unmatched` scenario
still proves "unmatched → left to human": `acceptRecommended` is a **global** fallback that
would auto-accept the caret-marked option of *any* unmatched prompt, which would defeat that
coverage. Exercising `acceptRecommended=on` would need its own config/run.
