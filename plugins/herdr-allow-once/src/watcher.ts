import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import { PromptDetector } from "./detector.js";
import { resolve as resolvePrompt } from "./approver.js";
import { resolveSocketPath, api } from "./herdr.js";
import { isEnabled, writeRuntime, type Runtime, type Decision } from "./state.js";

const POLL_MS = Number(process.env.HERDR_ALLOW_ONCE_POLL_MS) || 600;

/**
 * Poll herdr for panes whose agent is `blocked`; read the detection buffer,
 * run the detector, and send the "allow once" key when the rules allow it.
 * Polling (vs a subscription) because agent-status subscriptions are per-pane
 * and connections are one-shot — polling covers all panes and self-heals across
 * herdr restarts.
 */
function main(): void {
  const loaded = loadConfig();
  const { config } = loaded;
  const socketPath = resolveSocketPath(config.socketPath);

  const logPath =
    config.logFile ??
    (process.env.HERDR_PLUGIN_STATE_DIR
      ? join(process.env.HERDR_PLUGIN_STATE_DIR, "herdr-allow-once.log")
      : null);
  const log = (obj: Record<string, unknown>) => {
    if (!logPath) return;
    try {
      appendFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...obj }) + "\n");
    } catch {
      /* never crash on logging */
    }
  };

  // De-dup: remember the last prompt signature we answered per pane.
  const lastHandled = new Map<string, string>();
  const inFlight = new Set<string>();
  let serverUp = true;

  const rt: Runtime = {
    startedAt: new Date().toISOString(),
    lastPollTs: Date.now(),
    pid: process.pid,
    serverUp: true,
    answered: 0,
    recent: [],
  };
  const record = (d: Decision) => {
    rt.recent.push(d);
    if (rt.recent.length > 20) rt.recent.shift();
  };
  const heartbeat = () => {
    rt.lastPollTs = Date.now();
    rt.serverUp = serverUp;
    writeRuntime(rt);
  };

  // Stamp a per-workspace sidebar badge each poll (ttl > poll, so it vanishes
  // within a few seconds if the watcher dies — absence means "not running").
  // No pane/process spawn: pushed over the socket the watcher already holds.
  const updateIndicator = (workspaceIds: Array<string | undefined>) => {
    if (!config.showIndicator) return;
    const on = isEnabled();
    const value = on ? `● on${rt.answered ? ` ✓${rt.answered}` : ""}` : "○ off";
    const seen = new Set<string>();
    for (const ws of workspaceIds) {
      if (!ws || seen.has(ws)) continue;
      seen.add(ws);
      void api
        .workspaceReportMetadata(socketPath, ws, { [config.indicatorToken]: value }, POLL_MS * 5)
        .catch(() => {
          /* indicator is best-effort */
        });
    }
  };

  const handlePane = async (pane: string) => {
    if (inFlight.has(pane)) return;
    inFlight.add(pane);
    try {
      const rd = await api.paneRead(socketPath, pane);
      const text = rd.read?.text ?? "";
      const prompt = new PromptDetector().feed(text);
      if (!prompt) {
        lastHandled.delete(pane); // no prompt now -> a later one can be answered
        return;
      }
      if (prompt.allowOnceNum === null || prompt.denyNum === null) return; // half-rendered
      if (lastHandled.get(pane) === prompt.signature) return; // already answered

      const res = resolvePrompt(prompt, config, loaded.rules);
      log({
        event: "prompt",
        pane,
        kind: prompt.kind,
        tool: prompt.event?.tool,
        arg: prompt.event?.argument,
        action: res.action,
        decision: res.decision,
        reason: res.reason,
      });
      if (res.action === "skip") return;

      const num = res.action === "allow" ? prompt.allowOnceNum : prompt.denyNum;
      if (num === null) return;

      const detail = `${prompt.event?.tool ?? prompt.kind}${prompt.event?.argument ? " " + prompt.event.argument : ""}`;

      if (!isEnabled()) {
        lastHandled.set(pane, prompt.signature);
        log({ event: "paused", pane, action: res.action, detail });
        record({ ts: new Date().toISOString(), pane, action: "paused", detail });
        writeRuntime(rt);
        return;
      }

      lastHandled.set(pane, prompt.signature);
      if (config.dryRun) {
        log({ event: "dry_run", pane, wouldSend: [String(num), "enter"] });
        record({ ts: new Date().toISOString(), pane, action: "dry-run", detail });
        writeRuntime(rt);
        return;
      }
      await api.sendKeys(socketPath, pane, [String(num), "enter"]);
      log({ event: "sent", pane, keys: [String(num), "enter"], action: res.action });
      rt.answered += 1;
      record({ ts: new Date().toISOString(), pane, action: res.action, detail });
      writeRuntime(rt);
    } catch (e) {
      log({ event: "pane_error", pane, error: (e as Error).message });
    } finally {
      inFlight.delete(pane);
    }
  };

  const tick = async () => {
    try {
      const { panes } = await api.paneList(socketPath);
      if (!serverUp) {
        serverUp = true;
        log({ event: "server_up" });
      }
      // Scan every pane's detection buffer. herdr does not reliably classify
      // Claude as an "agent" (status often stays "unknown"), so we don't gate on
      // agent_status; the detector itself decides whether a prompt is present.
      // A blocked status, when present, just prioritises that pane.
      const ordered = [...panes].sort(
        (a, b) => (b.agent_status === "blocked" ? 1 : 0) - (a.agent_status === "blocked" ? 1 : 0),
      );
      const present = new Set(ordered.map((p) => p.pane_id));
      for (const p of ordered) void handlePane(p.pane_id);
      for (const pane of [...lastHandled.keys()]) {
        if (!present.has(pane)) lastHandled.delete(pane);
      }
      updateIndicator(ordered.map((p) => p.workspace_id));
    } catch (e) {
      if (serverUp) {
        serverUp = false;
        log({ event: "server_down", error: (e as Error).message });
      }
    } finally {
      heartbeat();
    }
  };

  log({
    event: "start",
    socketPath,
    pollMs: POLL_MS,
    autoApprove: config.autoApprove,
    defaultDecision: config.defaultDecision,
    promptKinds: config.promptKinds,
    dryRun: config.dryRun,
    seededFrom: loaded.seededFrom,
  });

  writeRuntime(rt);
  setInterval(() => void tick(), POLL_MS);
  void tick();
}

main();
