/**
 * Small, text-level edits of herdr's config.toml. No TOML parser: the file is
 * the user's, and everything outside the one line being added must stay exactly
 * as they wrote it, comments and spacing included.
 */

/**
 * Give the `[[keys.command]]` table whose `command` is exactly `command` a
 * `description`, when it has none. herdr shows that text in its keybind help
 * (`prefix+?`); without it the binding is listed as "custom command".
 *
 * A table that already has a description is left alone, whatever it says: the
 * user may have reworded it. A table bound to any other command is never
 * touched. Returns the new text and whether a line was added.
 */
export function ensureKeyDescription(
  text: string,
  command: string,
  description: string,
): { text: string; added: boolean } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const value = (l: string, key: string): string | null => {
    const m = l.match(new RegExp(`^\\s*${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*(?:#.*)?$`));
    return m ? (m[1] ?? "").replace(/\\(.)/g, "$1") : null;
  };
  const isHeader = (l: string) => /^\s*\[/.test(l);

  let added = false;
  for (let i = 0; i < lines.length; i++) {
    if (value(lines[i]!, "command") !== command) continue;
    // Bounds of the table this line sits in.
    let start = i;
    while (start > 0 && !isHeader(lines[start]!)) start--;
    if (!/^\s*\[\[keys\.command\]\]\s*(?:#.*)?$/.test(lines[start]!)) continue;
    let end = i + 1;
    while (end < lines.length && !isHeader(lines[end]!)) end++;
    if (lines.slice(start, end).some((l) => /^\s*description\s*=/.test(l))) continue;
    const indent = (lines[i]!.match(/^\s*/) ?? [""])[0];
    lines.splice(i + 1, 0, `${indent}description = ${JSON.stringify(description)}`);
    added = true;
    i++;
  }
  return { text: added ? lines.join(eol) : text, added };
}

/**
 * Point `[[keys.command]]` tables of ours at a new command: every table whose
 * `command` satisfies `isOurs` gets `type` and `command` replaced (a missing
 * `type` line is added). `key`, `description` and everything else in the table
 * stay as they are. A table already holding exactly `type` + `command` is not
 * touched. Returns how many tables matched and whether any line changed.
 */
export function retargetKeyCommand(
  text: string,
  isOurs: (command: string) => boolean,
  type: string,
  command: string,
): { text: string; found: number; changed: boolean } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const str = (l: string, key: string): string | null => {
    const m = l.match(new RegExp(`^\\s*${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)')\\s*(?:#.*)?$`));
    if (!m) return null;
    return m[2] !== undefined ? m[2] : (m[1] ?? "").replace(/\\(.)/g, "$1");
  };
  const isHeader = (l: string) => /^\s*\[/.test(l);

  let found = 0;
  let changed = false;
  for (let start = 0; start < lines.length; start++) {
    if (!/^\s*\[\[keys\.command\]\]\s*(?:#.*)?$/.test(lines[start]!)) continue;
    let end = start + 1;
    while (end < lines.length && !isHeader(lines[end]!)) end++;
    let cmdAt = -1;
    let typeAt = -1;
    for (let i = start + 1; i < end; i++) {
      if (cmdAt < 0 && str(lines[i]!, "command") !== null) cmdAt = i;
      if (typeAt < 0 && str(lines[i]!, "type") !== null) typeAt = i;
    }
    if (cmdAt < 0 || !isOurs(str(lines[cmdAt]!, "command")!)) continue;
    found++;
    const indent = (lines[cmdAt]!.match(/^\s*/) ?? [""])[0];
    const cmdLine = `${indent}command = ${JSON.stringify(command)}`;
    const typeLine = `${indent}type = ${JSON.stringify(type)}`;
    if (str(lines[cmdAt]!, "command") !== command) { lines[cmdAt] = cmdLine; changed = true; }
    if (typeAt < 0) { lines.splice(cmdAt, 0, typeLine); changed = true; }
    else if (str(lines[typeAt]!, "type") !== type) { lines[typeAt] = typeLine; changed = true; }
  }
  return { text: changed ? lines.join(eol) : text, found, changed };
}
