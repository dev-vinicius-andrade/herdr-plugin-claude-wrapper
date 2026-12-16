/**
 * Panel launcher: a small script, at a path that never changes, that starts the
 * config panel with the absolute path of node.
 *
 * Why: herdr starts a plugin pane (`node dist/edit.js`) with the *server's*
 * environment. Under a node version manager (fnm, nvm, volta) `node` is often
 * only on the PATH of interactive shells, or of the one shell the server was
 * started from, so the pane fails with "cannot find the file specified". Setup
 * runs where node works, so it records where node really is. The keybinds then
 * run this launcher as a `pane` command instead of asking herdr to open the
 * manifest pane.
 *
 * The launcher is rewritten on every setup (the plugin root moves on update);
 * its own path stays put, so the keybind in config.toml never needs to change.
 */

export interface LauncherPaths {
  /** Absolute node executable, symlinks/junctions resolved. */
  node: string;
  pluginRoot: string;
  configDir: string;
  stateDir: string;
}

export function launcherFileName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "panel.cmd" : "panel.sh";
}

/** Contents of the launcher script for `platform`. */
export function launcherScript(platform: NodeJS.Platform, p: LauncherPaths): string {
  if (platform === "win32") {
    // In a batch file a literal % must be doubled; `set "K=V"` keeps V verbatim otherwise.
    const b = (s: string) => s.replace(/%/g, "%%");
    const entry = `${p.pluginRoot}\\dist\\edit.js`;
    return [
      "@echo off",
      "rem Written by herdr-allow-once setup; rewritten on every plugin update.",
      "setlocal",
      `set "HERDR_PLUGIN_ROOT=${b(p.pluginRoot)}"`,
      `set "HERDR_PLUGIN_CONFIG_DIR=${b(p.configDir)}"`,
      `set "HERDR_PLUGIN_STATE_DIR=${b(p.stateDir)}"`,
      `set "NODE_EXE=${b(p.node)}"`,
      'if not exist "%NODE_EXE%" set "NODE_EXE=node"',
      `"%NODE_EXE%" "${b(entry)}" %*`,
      "if errorlevel 1 (",
      "  echo.",
      "  echo herdr-allow-once: the panel did not start. Run the plugin's setup action again.",
      "  pause",
      ")",
      "",
    ].join("\r\n");
  }
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/sh",
    "# Written by herdr-allow-once setup; rewritten on every plugin update.",
    `export HERDR_PLUGIN_ROOT=${q(p.pluginRoot)}`,
    `export HERDR_PLUGIN_CONFIG_DIR=${q(p.configDir)}`,
    `export HERDR_PLUGIN_STATE_DIR=${q(p.stateDir)}`,
    `NODE_EXE=${q(p.node)}`,
    '[ -x "$NODE_EXE" ] || NODE_EXE=node',
    `exec "$NODE_EXE" ${q(`${p.pluginRoot}/dist/edit.js`)} "$@"`,
    "",
  ].join("\n");
}

/**
 * The command string a keybind runs: herdr passes it to `cmd.exe /d /c` on
 * Windows and `/bin/sh -c` elsewhere. Quoted only when the path needs it.
 */
export function launcherCommand(platform: NodeJS.Platform, launcherPath: string, arg = ""): string {
  let exe: string;
  if (platform === "win32") exe = /[\s&()^]/.test(launcherPath) ? `"${launcherPath}"` : launcherPath;
  else exe = /^[\w@%+=:,./-]+$/.test(launcherPath) ? launcherPath : `'${launcherPath.replace(/'/g, `'\\''`)}'`;
  return arg ? `${exe} ${arg}` : exe;
}

/** True for a keybind command that runs our launcher, whatever directory it sits in. */
export function isLauncherCommand(command: string): boolean {
  return /herdr-allow-once[\\/]+panel\.(?:cmd|sh)\b/.test(command);
}
