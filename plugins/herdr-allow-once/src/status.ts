import { loadConfig } from "./config.js";
import { isEnabled, readRuntime } from "./state.js";

/** `herdr plugin action invoke ...status` — print watcher + config state. */
function main(): void {
  const on = isEnabled();
  const rt = readRuntime();
  const fresh = rt ? Date.now() - rt.lastPollTs < 3000 : false;
  const { config, rules, seededFrom } = loadConfig();

  const out: string[] = [];
  out.push(`herdr-allow-once`);
  out.push(`  state:     ${on ? "ON" : "OFF (paused)"}`);
  out.push(
    `  watcher:   ${!rt ? "not started" : fresh ? `running (pid ${rt.pid})` : "stale/stopped"}`,
  );
  if (rt) {
    const age = Math.round((Date.now() - rt.lastPollTs) / 1000);
    out.push(`  answered:  ${rt.answered}   last poll: ${age}s ago   server: ${rt.serverUp ? "up" : "down"}`);
    const sessions = rt.sessions ?? [];
    out.push(`  sessions:  ${sessions.length ? sessions.join(", ") : "(none reachable)"}`);
  }
  out.push(`  mode:      ${config.autoApprove ? `auto (${config.defaultDecision})` : "autoApprove=false"}${config.dryRun ? " [dry-run]" : ""}`);
  out.push(`  kinds:     ${config.promptKinds.join(", ")}`);
  out.push(`  rules:     ${rules.allow.length} allow / ${rules.deny.length} deny / ${rules.ask.length} ask`);
  out.push(`  seeded:    ${seededFrom ?? "(none)"}`);

  if (rt && rt.recent.length) {
    out.push(`  recent:`);
    for (const d of rt.recent.slice(-8)) {
      out.push(`    ${d.ts.slice(11, 19)} ${d.action.padEnd(7)} ${d.pane}  ${d.detail}`);
    }
  }
  process.stdout.write(out.join("\n") + "\n");
}

main();
