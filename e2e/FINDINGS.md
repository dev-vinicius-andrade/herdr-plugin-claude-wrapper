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

## config-server definition (per the user, via the parent session)

`config-server` stands in for the user's real **config-manager** (`config.andradev.io`): the
host-inventory source of truth that sits **upstream** of `envmgr`. The parent `envmgr`
reads which hosts to use from it and registers/pushes them as child machines. It is **not**
in the plugin's decision path — the watcher never reads it. The user **confirmed** this
inventory-provider-upstream shape is the real flow, so the harness models it with a
**lightweight stub** (the real config-manager repo is separate and not needed here):
config-server writes a `hosts.json` inventory to a shared volume naming the child host;
envmgr reads it before covering the child. The stub stands in for config.andradev.io
itself; wiring the actual config-manager service is optional and not required for the
plugin e2e.
