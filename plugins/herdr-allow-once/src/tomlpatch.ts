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
