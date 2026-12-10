import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.js";

/** `herdr plugin action invoke ...status` — print watcher + config state. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function main(): void {
  const stateDir = process.env.HERDR_PLUGIN_STATE_DIR ?? process.cwd();
  const pidFile = join(stateDir, "watcher.pid");
  const logFile = join(stateDir, "herdr-allow-once.log");

  let running = false;
  let pid = 0;
  if (existsSync(pidFile)) {
    pid = Number(readFileSync(pidFile, "utf8").trim());
    running = Number.isInteger(pid) && pid > 0 && alive(pid);
  }

  const { config, rules, seededFrom } = loadConfig();

  const out: string[] = [];
  out.push(`herdr-allow-once`);
  out.push(`  watcher:   ${running ? `running (pid ${pid})` : "not running"}`);
  out.push(`  mode:      ${config.autoApprove ? `auto (${config.defaultDecision})` : "disabled"}${config.dryRun ? " [dry-run]" : ""}`);
  out.push(`  kinds:     ${config.promptKinds.join(", ")}`);
  out.push(`  rules:     ${rules.allow.length} allow / ${rules.deny.length} deny / ${rules.ask.length} ask`);
  out.push(`  seeded:    ${seededFrom ?? "(none)"}`);
  out.push(`  state dir: ${stateDir}`);

  if (existsSync(logFile)) {
    const lines = readFileSync(logFile, "utf8").trim().split(/\r?\n/);
    out.push(`  last events:`);
    for (const l of lines.slice(-8)) out.push(`    ${l}`);
  }

  process.stdout.write(out.join("\n") + "\n");
}

main();
