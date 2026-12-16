import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureKeyDescription } from "./tomlpatch.js";

const TOGGLE = "dev-vinicius-andrade.herdr-allow-once.toggle";
const OPEN = "herdr plugin pane open --plugin dev-vinicius-andrade.herdr-allow-once --entrypoint config";

// Shape of a real config.toml: other plugins' bindings, ours without a
// description (written by an old version), ours with one.
const REAL = `[[keys.command]]
key = "ctrl+h"
type = "plugin_action"
command = "herdr-nvim-nav.left"

[[keys.command]]
key = "prefix+a"
type = "plugin_action"
command = "${TOGGLE}"

[[keys.command]]
key = "prefix+e"
type = "shell"
command = "${OPEN}"
description = "edit herdr-allow-once rules"
`;

test("adds a description to our table that has none, right under its command", () => {
  const r = ensureKeyDescription(REAL, TOGGLE, "toggle herdr-allow-once (current space)");
  assert.equal(r.added, true);
  assert.match(
    r.text,
    /key = "prefix\+a"\ntype = "plugin_action"\ncommand = "dev-vinicius-andrade\.herdr-allow-once\.toggle"\ndescription = "toggle herdr-allow-once \(current space\)"\n\n\[\[keys\.command\]\]\nkey = "prefix\+e"/,
  );
  // nothing else moved
  assert.equal(r.text.replace('description = "toggle herdr-allow-once (current space)"\n', ""), REAL);
});

test("an existing description is kept, whatever it says", () => {
  const r = ensureKeyDescription(REAL, OPEN, "something else");
  assert.equal(r.added, false);
  assert.equal(r.text, REAL);
});

test("other plugins' tables are never touched", () => {
  const r = ensureKeyDescription(REAL, "not-there", "x");
  assert.equal(r.added, false);
  assert.equal(r.text, REAL);
});

test("idempotent", () => {
  const once = ensureKeyDescription(REAL, TOGGLE, "d").text;
  const twice = ensureKeyDescription(once, TOGGLE, "d");
  assert.equal(twice.added, false);
  assert.equal(twice.text, once);
});

test("keeps CRLF line endings and the table's indentation", () => {
  const crlf = `[[keys.command]]\r\n  key = "prefix+a"\r\n  command = "${TOGGLE}"\r\n`;
  const r = ensureKeyDescription(crlf, TOGGLE, "d");
  assert.equal(r.text, `[[keys.command]]\r\n  key = "prefix+a"\r\n  command = "${TOGGLE}"\r\n  description = "d"\r\n`);
});

test("the same command under another kind of table is left alone", () => {
  const other = `[plugins.x]\ncommand = "${TOGGLE}"\n`;
  assert.equal(ensureKeyDescription(other, TOGGLE, "d").added, false);
});

test("a description later in the same table counts, one in the next table does not", () => {
  const later = `[[keys.command]]\ncommand = "${TOGGLE}"\nkey = "prefix+a"\ndescription = "mine"\n`;
  assert.equal(ensureKeyDescription(later, TOGGLE, "d").added, false);
  const next = `[[keys.command]]\ncommand = "${TOGGLE}"\n\n[[keys.command]]\ncommand = "other"\ndescription = "theirs"\n`;
  assert.equal(ensureKeyDescription(next, TOGGLE, "d").added, true);
});
