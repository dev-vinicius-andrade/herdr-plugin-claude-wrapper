import { test } from "node:test";
import assert from "node:assert/strict";
import { launcherScript, launcherCommand, isLauncherCommand, launcherFileName } from "./launcher.js";
import { retargetKeyCommand } from "./tomlpatch.js";

const WIN = {
  node: "C:\\Users\\me\\AppData\\Roaming\\fnm\\node-versions\\v22.1.0\\installation\\node.exe",
  pluginRoot: "C:\\Users\\me\\AppData\\Roaming\\herdr\\plugins\\github-installations\\x\\1-0\\checkout\\plugins\\herdr-allow-once",
  configDir: "C:\\Users\\me\\AppData\\Roaming\\herdr\\plugins\\config\\dev-vinicius-andrade.herdr-allow-once",
  stateDir: "C:\\Users\\me\\AppData\\Local\\herdr\\plugins\\dev-vinicius-andrade.herdr-allow-once",
};

test("windows launcher starts node by its full path and passes arguments on", () => {
  const s = launcherScript("win32", WIN);
  assert.match(s, /^@echo off\r\n/);
  assert.ok(s.includes(`set "NODE_EXE=${WIN.node}"`));
  assert.ok(s.includes(`"%NODE_EXE%" "${WIN.pluginRoot}\\dist\\edit.js" %*`));
  assert.ok(s.includes(`set "HERDR_PLUGIN_CONFIG_DIR=${WIN.configDir}"`));
  assert.ok(s.includes(`set "HERDR_PLUGIN_STATE_DIR=${WIN.stateDir}"`));
});

test("windows launcher falls back to PATH when the recorded node is gone", () => {
  assert.ok(launcherScript("win32", WIN).includes('if not exist "%NODE_EXE%" set "NODE_EXE=node"'));
});

test("a percent sign in a path is doubled for batch", () => {
  const s = launcherScript("win32", { ...WIN, pluginRoot: "C:\\a%b" });
  assert.ok(s.includes('set "HERDR_PLUGIN_ROOT=C:\\a%%b"'));
});

test("unix launcher quotes paths, including one with a single quote", () => {
  const s = launcherScript("linux", { node: "/opt/n o'de/bin/node", pluginRoot: "/p", configDir: "/c", stateDir: "/s" });
  assert.match(s, /^#!\/bin\/sh\n/);
  assert.ok(s.includes(`NODE_EXE='/opt/n o'\\''de/bin/node'`));
  assert.ok(s.includes(`exec "$NODE_EXE" '/p/dist/edit.js' "$@"`));
});

test("keybind command is quoted only when the path needs it", () => {
  assert.equal(launcherCommand("win32", "C:\\a\\panel.cmd", "missed"), "C:\\a\\panel.cmd missed");
  assert.equal(launcherCommand("win32", "C:\\my dir\\panel.cmd"), '"C:\\my dir\\panel.cmd"');
  assert.equal(launcherCommand("linux", "/home/me/.config/herdr/panel.sh", "missed"), "/home/me/.config/herdr/panel.sh missed");
  assert.equal(launcherCommand("linux", "/my dir/panel.sh"), "'/my dir/panel.sh'");
});

test("recognises its own keybind command, not the old one or someone else's", () => {
  const p = `${WIN.configDir}\\${launcherFileName("win32")}`;
  assert.equal(isLauncherCommand(launcherCommand("win32", p, "missed")), true);
  assert.equal(isLauncherCommand("/home/me/.config/herdr/plugins/config/dev-vinicius-andrade.herdr-allow-once/panel.sh"), true);
  assert.equal(isLauncherCommand("herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint missed"), false);
  assert.equal(isLauncherCommand("C:\\other\\panel.cmd"), false);
});

// ---- retargetKeyCommand ----------------------------------------------------

const OLD = "herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint missed";
const TOML = `[[keys.command]]
key = "ctrl+h"
type = "plugin_action"
command = "herdr-nvim-nav.left"

[[keys.command]]
key = "prefix+m"
type = "shell"
command = "${OLD}"
description = "mine, reworded"
`;

test("retarget rewrites type and command of our table only, keeps key and description", () => {
  const cmd = "C:\\a\\herdr-allow-once\\panel.cmd missed";
  const r = retargetKeyCommand(TOML, (c) => c === OLD, "pane", cmd);
  assert.equal(r.found, 1);
  assert.equal(r.changed, true);
  assert.equal(
    r.text,
    TOML.replace('type = "shell"', 'type = "pane"').replace(`command = "${OLD}"`, 'command = "C:\\\\a\\\\herdr-allow-once\\\\panel.cmd missed"'),
  );
});

test("retarget is idempotent and reads back its own escaped path", () => {
  const cmd = "C:\\a\\herdr-allow-once\\panel.cmd missed";
  const once = retargetKeyCommand(TOML, (c) => c === OLD, "pane", cmd).text;
  const twice = retargetKeyCommand(once, (c) => c === cmd, "pane", cmd);
  assert.equal(twice.found, 1);
  assert.equal(twice.changed, false);
  assert.equal(twice.text, once);
});

test("retarget adds a missing type line and reports nothing found when the table is absent", () => {
  const noType = `[[keys.command]]\nkey = "prefix+m"\ncommand = "${OLD}"\n`;
  const r = retargetKeyCommand(noType, (c) => c === OLD, "pane", "x");
  assert.equal(r.text, `[[keys.command]]\nkey = "prefix+m"\ntype = "pane"\ncommand = "x"\n`);
  assert.equal(retargetKeyCommand(TOML, () => false, "pane", "x").found, 0);
});
