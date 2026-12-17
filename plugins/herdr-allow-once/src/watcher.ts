import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, configFilePath, fileMtimeMs } from "./config.js";
import { PromptDetector } from "./detector.js";
import { resolve as resolvePrompt } from "./approver.js";
import { discoverSockets, sessionLabel, api } from "./herdr.js";
import { MissedTracker, causeOfSkip, looksLikeUnparsedPrompt, type Unanswered } from "./analyzer.js";
import { recordMissed, updateMissedWait, type MissedCause } from "./missed.js";
import { addRule } from "./configwrite.js";
import {
  isSpaceEnabled,
  spaceKey,
  writeRuntime,
  recordSeenPrompt,
  type Runtime,
  type Decision,
} from "./state.js";

const POLL_MS = Number(process.env.HERDR_ALLOW_ONCE_POLL_MS) || 600;
/** A prompt we answered that is still waiting this long after gets answered again. */
const RESEND_MS = Number(process.env.HERDR_ALLOW_ONCE_RESEND_MS) || 1500;
/** Answers in a row to one unchanged prompt before giving up and leaving it to the human. */
const MAX_SENDS = 20;

/**
 * Poll every herdr session socket for panes blocked on a permission prompt; read
 * the detection buffer, run the detector, and send the "allow once" key when the
 * rules allow it.
 *
 * herdr 0.9.5 runs one server per session (its own socket), so the watcher
 * re-discovers the full socket set each tick and polls all of them — one watcher
 * covers every session, and sessions that start or stop are picked up/dropped
 * automatically. Polling (vs a subscription) because connections are one-shot and
 * self-heal across herdr restarts.
 */
function main(): void {
  // Mutable so the watcher can hot-reload config.json edits (see reloadConfig).
  let loaded = loadConfig();
  let configMtime = fileMtimeMs(configFilePath());

  const logPath =
    loaded.config.logFile ??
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

  // De-dup / concurrency guards, keyed by "<socket>\u0000<pane>" so the same pane
  // id in two different sessions never collides.
  const lastHandled = new Map<string, string>();
  // Per-pane signature of the prompt last recorded to recent-prompts.json, so a
  // prompt lingering on screen across polls is recorded (and counted) once.
  const lastSeen = new Map<string, string>();
  // Per-pane record of the keys last sent: which prompt, when, how many times in
  // a row. An answered prompt normally vanishes within a poll. One that is still
  // there is either a new prompt identical to the last (agents queue the same
  // edit / command back to back, with no gap for a poll to notice) or one whose
  // keys never landed. Both are waiting for the same answer, so it is sent again.
  const sent = new Map<string, { signature: string; at: number; count: number }>();
  // Per-pane signature of the skipped prompt last logged, so a prompt left to
  // the human is logged once, not on every poll while it waits.
  const skipLogged = new Map<string, string>();
  const inFlight = new Set<string>();

  // Prompts the watcher is not answering: recorded with the reason for the
  // panel, and (autoLearn) turned into an exact allow rule when harmless.
  const tracker = new MissedTracker({
    now: () => Date.now(),
    record: (p) => recordMissed(p),
    updateWait: (key, ms) => updateMissedWait(key, ms),
    learn: (rule) => {
      const path = configFilePath();
      if (!path) return false;
      try {
        addRule(path, "allow", rule);
        return true;
      } catch {
        return false;
      }
    },
    log: (obj) => log(obj),
  });
  // Per-socket up/down, so we log a transition once rather than every poll.
  const socketUp = new Map<string, boolean>();

  const rt: Runtime = {
    startedAt: new Date().toISOString(),
    lastPollTs: Date.now(),
    pid: process.pid,
    serverUp: false,
    answered: 0,
    answeredBySpace: {},
    recent: [],
    sessions: [],
  };
  const record = (d: Decision) => {
    rt.recent.push(d);
    if (rt.recent.length > 20) rt.recent.shift();
  };

  const key = (socket: string, pane: string) => `${socket}\u0000${pane}`;

  // Stamp a per-workspace sidebar badge each poll (ttl > poll, so it vanishes
  // within a few seconds if the watcher dies — absence means "not running").
  // No pane/process spawn: pushed over the socket the watcher already holds.
  const updateIndicator = (socket: string, workspaceIds: Array<string | undefined>) => {
    if (!loaded.config.showIndicator) return;
    const session = sessionLabel(socket);
    const seen = new Set<string>();
    for (const ws of workspaceIds) {
      if (!ws || seen.has(ws)) continue;
      seen.add(ws);
      // Per-space badge: this workspace's own on/off state and its own count.
      const sk = spaceKey(session, ws);
      const on = isSpaceEnabled(sk);
      const n = rt.answeredBySpace?.[sk] ?? 0;
      const value = on ? `● on${n ? ` ✓${n}` : ""}` : "○ off";
      void api
        .workspaceReportMetadata(socket, ws, { [loaded.config.indicatorToken]: value }, POLL_MS * 5)
        .catch(() => {
          /* indicator is best-effort */
        });
    }
  };

  const handlePane = async (socket: string, pane: string, workspaceId: string) => {
    const k = key(socket, pane);
    if (inFlight.has(k)) return;
    inFlight.add(k);
    try {
      const rd = await api.paneRead(socket, pane);
      const text = rd.read?.text ?? "";
      const prompt = new PromptDetector().feed(text);
      const session = sessionLabel(socket);
      const unanswered = (cause: MissedCause, reason: string, p: typeof prompt): void => {
        const u: Unanswered = {
          cause,
          reason,
          tool: p?.event?.tool ?? "",
          argument: p?.event?.argument ?? "",
          kind: p?.kind ?? "other",
          // No parsed prompt: key on the question line so repeats collapse.
          signature: p?.signature ?? `undetected:${(text.match(/Do you (?:want to|trust)[^\r\n]*/i) ?? [""])[0]}`,
          session,
          pane,
          text,
        };
        tracker.unanswered(k, u, loaded.config);
      };
      if (!prompt) {
        lastHandled.delete(k); // no prompt now -> a later one can be answered
        lastSeen.delete(k);
        sent.delete(k);
        skipLogged.delete(k);
        // Reads like a selector, but nothing in it was recognised: report it.
        if (looksLikeUnparsedPrompt(text)) {
          unanswered("undetected", "looks like a prompt, but no Yes/No options or marked option were recognised", null);
        } else {
          tracker.cleared(k);
        }
        return;
      }
      // Anti half-render: a Yes/No prompt mid-draw may show "Yes" before "No".
      // Wait for both. A recommended-only decision prompt (neither Yes nor No)
      // has no such pair, so let it through to the approver.
      const looksYesNo = prompt.allowOnceNum !== null || prompt.denyNum !== null;
      if (looksYesNo && (prompt.allowOnceNum === null || prompt.denyNum === null)) return;

      const res = resolvePrompt(prompt, loaded.config, loaded.rules);

      // Prompt-like text that is not the last thing in the pane (a `cat` of a log
      // or README, an old transcript) is not a selector waiting for input: never
      // type into it, and keep it out of the rule builder. Logged once.
      if (loaded.config.requireLivePrompt && !prompt.live) {
        if (lastSeen.get(k) !== prompt.signature) {
          lastSeen.set(k, prompt.signature);
          log({ event: "not_live", session, pane, kind: prompt.kind, reason: res.reason });
        }
        unanswered("not-live", res.reason, prompt);
        return;
      }

      // Record every distinct prompt we see (even ones we skip), so the config
      // panel can turn it into a rule with one keypress. Once per signature.
      if (lastSeen.get(k) !== prompt.signature) {
        lastSeen.set(k, prompt.signature);
        recordSeenPrompt({
          tool: prompt.event?.tool ?? "",
          argument: prompt.event?.argument ?? "",
          kind: prompt.kind,
          signature: prompt.signature,
          disposition: res.action,
          decision: res.decision,
        });
      }

      const prior = sent.get(k);
      const again =
        prior !== undefined &&
        prior.signature === prompt.signature &&
        lastHandled.get(k) === prompt.signature;
      if (lastHandled.get(k) === prompt.signature) {
        // Handled without sending (paused, dry run), or sent a moment ago.
        if (!again || Date.now() - prior.at < RESEND_MS) return;
        if (prior.count >= MAX_SENDS) {
          if (prior.count === MAX_SENDS) {
            prior.count += 1;
            log({ event: "gave_up", session, pane, sends: MAX_SENDS, reason: "prompt still waiting after repeated answers; left to human" });
          }
          unanswered("gave-up", `answered ${MAX_SENDS} times, prompt never went away`, prompt);
          return;
        }
      }
      if (res.action === "skip") {
        // Left to the human: log it once, then let the analyzer follow it.
        if (skipLogged.get(k) !== prompt.signature) {
          skipLogged.set(k, prompt.signature);
          log({
            event: "prompt",
            session,
            pane,
            kind: prompt.kind,
            tool: prompt.event?.tool,
            arg: prompt.event?.argument,
            action: res.action,
            decision: res.decision,
            reason: res.reason,
          });
        }
        const cause = causeOfSkip(res.skip);
        if (cause) unanswered(cause, res.reason, prompt);
        else tracker.cleared(k);
        return;
      }
      skipLogged.delete(k);
      log({
        event: "prompt",
        session,
        pane,
        kind: prompt.kind,
        tool: prompt.event?.tool,
        arg: prompt.event?.argument,
        action: res.action,
        decision: res.decision,
        reason: res.reason,
      });

      const num = res.optionNum;
      if (num === null) return;

      const detail = `${prompt.event?.tool ?? prompt.kind}${prompt.event?.argument ? " " + prompt.event.argument : ""}`;
      const paneLabel = `${session}:${pane}`;

      if (!isSpaceEnabled(spaceKey(session, workspaceId))) {
        lastHandled.set(k, prompt.signature);
        log({ event: "paused", session, pane, workspace: workspaceId, action: res.action, detail });
        record({ ts: new Date().toISOString(), pane: paneLabel, action: "paused", detail });
        writeRuntime(rt);
        tracker.cleared(k); // paused on purpose: not a missed prompt
        return;
      }

      // The pane may have changed since the read above (the human answered, the
      // prompt was replaced). Keys sent now would land in whatever is on screen,
      // e.g. "1" + Enter submitted as a chat message. Read again and only answer
      // the very same prompt, still waiting.
      const fresh = new PromptDetector().feed((await api.paneRead(socket, pane)).read?.text ?? "");
      if (!fresh || fresh.signature !== prompt.signature || (loaded.config.requireLivePrompt && !fresh.live)) {
        log({ event: "changed_before_send", session, pane, detail });
        return;
      }

      lastHandled.set(k, prompt.signature);
      if (loaded.config.dryRun) {
        log({ event: "dry_run", session, pane, wouldSend: [String(num), "enter"] });
        record({ ts: new Date().toISOString(), pane: paneLabel, action: "dry-run", detail });
        writeRuntime(rt);
        return;
      }
      try {
        await api.sendKeys(socket, pane, [String(num), "enter"]);
      } catch (e) {
        // Not answered after all: let the next poll try again, and report it.
        lastHandled.delete(k);
        unanswered("send-error", `sending keys failed: ${(e as Error).message}`, prompt);
        throw e;
      }
      tracker.cleared(k);
      const count = again ? prior.count + 1 : 1;
      sent.set(k, { signature: prompt.signature, at: Date.now(), count });
      log({
        event: "sent",
        session,
        pane,
        keys: [String(num), "enter"],
        action: res.action,
        ...(count > 1 ? { repeat: count } : {}),
      });
      rt.answered += 1;
      const sk = spaceKey(session, workspaceId);
      rt.answeredBySpace = rt.answeredBySpace ?? {};
      rt.answeredBySpace[sk] = (rt.answeredBySpace[sk] ?? 0) + 1;
      record({ ts: new Date().toISOString(), pane: paneLabel, action: res.action, detail });
      writeRuntime(rt);
    } catch (e) {
      log({ event: "pane_error", session: sessionLabel(socket), pane, error: (e as Error).message });
    } finally {
      inFlight.delete(k);
    }
  };

  const tickSocket = async (socket: string): Promise<boolean> => {
    try {
      const { panes } = await api.paneList(socket);
      if (socketUp.get(socket) !== true) {
        socketUp.set(socket, true);
        log({ event: "server_up", session: sessionLabel(socket), socket });
      }
      // Scan every pane's detection buffer. herdr does not reliably classify
      // Claude as an "agent" (status often stays "unknown"), so we don't gate on
      // agent_status; the detector itself decides whether a prompt is present.
      // A blocked status, when present, just prioritises that pane.
      const ordered = [...panes].sort(
        (a, b) => (b.agent_status === "blocked" ? 1 : 0) - (a.agent_status === "blocked" ? 1 : 0),
      );
      const present = new Set(ordered.map((p) => key(socket, p.pane_id)));
      for (const p of ordered) void handlePane(socket, p.pane_id, p.workspace_id);
      for (const k of [...lastHandled.keys()]) {
        if (k.startsWith(socket + "\u0000") && !present.has(k)) {
          lastHandled.delete(k);
          lastSeen.delete(k);
          sent.delete(k);
          skipLogged.delete(k);
          tracker.forget(k);
        }
      }
      updateIndicator(socket, ordered.map((p) => p.workspace_id));
      return true;
    } catch (e) {
      if (socketUp.get(socket) !== false) {
        socketUp.set(socket, false);
        log({ event: "server_down", session: sessionLabel(socket), socket, error: (e as Error).message });
      }
      return false;
    }
  };

  // Hot-reload config.json when its mtime changes, so edits from the `edit`
  // entrypoint (or any editor) take effect within a poll — no watcher restart.
  const reloadConfig = () => {
    const path = configFilePath();
    const mtime = fileMtimeMs(path);
    if (mtime === configMtime) return;
    configMtime = mtime;
    try {
      loaded = loadConfig();
      log({
        event: "config_reloaded",
        path,
        defaultDecision: loaded.config.defaultDecision,
        acceptRecommended: loaded.config.acceptRecommended,
        allow: loaded.rules.allow.length,
        deny: loaded.rules.deny.length,
        ask: loaded.rules.ask.length,
      });
    } catch (e) {
      log({ event: "config_reload_error", path, error: (e as Error).message });
    }
  };

  const tick = async () => {
    reloadConfig();
    const sockets = discoverSockets(loaded.config.socketPath);
    // Drop state for sockets that no longer exist (session closed).
    const live = new Set(sockets);
    for (const s of [...socketUp.keys()]) if (!live.has(s)) socketUp.delete(s);
    for (const k of [...lastHandled.keys()]) {
      const s = k.slice(0, k.indexOf("\u0000"));
      if (!live.has(s)) lastHandled.delete(k);
    }
    for (const k of [...lastSeen.keys()]) {
      const s = k.slice(0, k.indexOf("\u0000"));
      if (!live.has(s)) lastSeen.delete(k);
    }

    const results = await Promise.all(sockets.map((s) => tickSocket(s)));
    const upSessions = sockets.filter((_, i) => results[i]).map(sessionLabel);

    rt.lastPollTs = Date.now();
    rt.serverUp = upSessions.length > 0;
    rt.sessions = upSessions;
    writeRuntime(rt);
  };

  log({
    event: "start",
    sockets: discoverSockets(loaded.config.socketPath),
    pollMs: POLL_MS,
    autoApprove: loaded.config.autoApprove,
    defaultDecision: loaded.config.defaultDecision,
    promptKinds: loaded.config.promptKinds,
    dryRun: loaded.config.dryRun,
    acceptRecommended: loaded.config.acceptRecommended,
    seededFrom: loaded.seededFrom,
  });

  writeRuntime(rt);
  setInterval(() => void tick(), POLL_MS);
  void tick();
}

main();
