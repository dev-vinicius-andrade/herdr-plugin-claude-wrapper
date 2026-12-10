import { appendFileSync } from "node:fs";
import * as pty from "node-pty";
import { PromptDetector, type DetectedPrompt } from "./detector.js";
import { resolve as resolvePrompt } from "./approver.js";
import type { LoadedConfig } from "./config.js";

export interface RunOptions {
  command: string;
  commandArgs: string[];
  loaded: LoadedConfig;
  /** ms to wait after detecting a prompt before answering (let it finish rendering) */
  debounceMs?: number;
}

interface SpawnSpec {
  file: string;
  args: string[];
}

function buildSpawn(command: string, args: string[]): SpawnSpec {
  if (process.platform === "win32") {
    // Resolve PATH shims (.cmd) via the command processor.
    const comspec = process.env.ComSpec ?? "cmd.exe";
    return { file: comspec, args: ["/d", "/s", "/c", command, ...args] };
  }
  return { file: command, args };
}

export function run(opts: RunOptions): Promise<number> {
  const { config } = opts.loaded;
  const debounceMs = opts.debounceMs ?? 180;

  if (config.tracePath) {
    try {
      appendFileSync(config.tracePath, `\n===== herdr trace start ${new Date().toISOString()} =====\n`);
    } catch {
      /* ignore */
    }
  }

  const log = (obj: Record<string, unknown>) => {
    if (!config.logFile) return;
    try {
      appendFileSync(config.logFile, JSON.stringify({ ts: new Date().toISOString(), ...obj }) + "\n");
    } catch {
      /* logging must never crash the session */
    }
  };

  const cols = process.stdout.columns ?? 80;
  const rows = process.stdout.rows ?? 30;
  const spec = buildSpawn(opts.command, opts.commandArgs);

  const child = pty.spawn(spec.file, spec.args, {
    name: "xterm-256color",
    cols,
    rows,
    cwd: process.cwd(),
    env: process.env as Record<string, string>,
  });

  const detector = new PromptDetector({ extraPatterns: config.promptPatterns });

  let lastHandledSig: string | null = null;
  let pendingSig: string | null = null;
  let timer: NodeJS.Timeout | null = null;

  const QUESTION_DBG = /Do you (?:want to|trust)|allow all|don't ask again/i;
  let lastDebugTail = "";
  const maybeDebug = () => {
    if (!config.debug) return;
    const tail = detector.snapshot();
    if (!QUESTION_DBG.test(tail)) return;
    const slice = tail.slice(-1400);
    if (slice === lastDebugTail) return;
    lastDebugTail = slice;
    log({ event: "debug", tail: slice });
  };

  const act = () => {
    timer = null;
    const p = detector.feed(""); // re-inspect current tail
    if (!p || p.signature !== pendingSig) {
      pendingSig = null;
      return;
    }
    pendingSig = null;
    answer(p);
  };

  const answer = (p: DetectedPrompt) => {
    const res = resolvePrompt(p, config, opts.loaded.rules);
    log({ event: "prompt", kind: p.kind, tool: p.event?.tool, arg: p.event?.argument, action: res.action, decision: res.decision, reason: res.reason, signature: p.signature });
    if (res.action === "skip" || !res.keystroke) return;
    lastHandledSig = p.signature;
    if (config.dryRun) {
      log({ event: "dryRun", wouldSend: res.keystroke, action: res.action });
      return;
    }
    child.write(res.keystroke);
  };

  const onDetected = (p: DetectedPrompt | null) => {
    if (!p) {
      if (lastHandledSig !== null) lastHandledSig = null; // prompt gone; allow re-answer later
      return;
    }
    // Wait for a fully-rendered box: both the allow-once and a deny option must
    // be parsed, else we're looking at a half-drawn frame.
    if (p.allowOnceNum === null || p.denyNum === null) return;
    if (p.signature === lastHandledSig) return; // already answered this one
    if (p.signature === pendingSig) return; // already scheduled
    pendingSig = p.signature;
    if (timer) clearTimeout(timer);
    timer = setTimeout(act, debounceMs);
  };

  // PTY -> our stdout, and feed the detector.
  log({ event: "start", command: opts.command, autoApprove: config.autoApprove, dryRun: config.dryRun });

  child.onData((data) => {
    process.stdout.write(data);
    if (config.tracePath) {
      try {
        appendFileSync(config.tracePath, data);
      } catch {
        /* ignore */
      }
    }
    onDetected(detector.feed(data));
    maybeDebug();
  });

  // Our stdin -> PTY (raw so the TUI gets keys directly).
  const stdin = process.stdin;
  const wasRaw = stdin.isTTY ? stdin.isRaw : false;
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();
  const onInput = (d: Buffer) => child.write(d.toString("utf8"));
  stdin.on("data", onInput);

  const onResize = () => child.resize(process.stdout.columns ?? cols, process.stdout.rows ?? rows);
  process.stdout.on("resize", onResize);

  return new Promise<number>((resolveExit) => {
    child.onExit(({ exitCode }) => {
      if (timer) clearTimeout(timer);
      stdin.off("data", onInput);
      process.stdout.off("resize", onResize);
      if (stdin.isTTY) stdin.setRawMode(wasRaw);
      stdin.pause();
      resolveExit(exitCode ?? 0);
    });
  });
}
