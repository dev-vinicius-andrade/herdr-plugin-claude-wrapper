# Single image for every e2e service (config-server, envmgr, user-machine).
# Each service picks its role via its compose `command`. Build context is the
# REPO ROOT (see compose.yaml) so the LOCAL plugin checkout is what gets tested.
FROM docker.io/library/node:22-bookworm

# --- herdr binary (pinned; matches the 0.9.5 one-server-per-session model) ---
ARG HERDR_REF=preview-2026-12-05-47171967debc
ARG HERDR_ASSET=herdr-linux-x86_64
RUN set -eux; \
    curl -fSL -o /usr/local/bin/herdr \
      "https://github.com/herdrdev/herdr/releases/download/${HERDR_REF}/${HERDR_ASSET}"; \
    chmod +x /usr/local/bin/herdr; \
    herdr --version

# --- build the LOCAL plugin checkout (npm ci && npm run build) ---
# plugin link does NOT run the manifest [[build]] steps, so we build dist/ here.
COPY plugins/herdr-allow-once /opt/plugin
RUN set -eux; cd /opt/plugin; npm ci; npm run build; test -f dist/watcher.js

# --- e2e fixtures (fake-claude, seeding helper, entrypoints, plugin config) ---
COPY e2e/fixtures /opt/e2e
RUN chmod +x /opt/e2e/*.sh

ENV XDG_CONFIG_HOME=/root/.config
WORKDIR /root
# Default command is overridden per service in compose.yaml.
CMD ["bash", "-lc", "tail -f /dev/null"]
