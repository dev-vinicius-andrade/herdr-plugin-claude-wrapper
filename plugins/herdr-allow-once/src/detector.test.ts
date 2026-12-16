import { test } from "node:test";
import assert from "node:assert/strict";
import { PromptDetector, stripAnsi } from "./detector.js";

test("stripAnsi removes escape codes", () => {
  assert.equal(stripAnsi("\u001b[2mhi\u001b[0m"), "hi");
});

// Real capture shape: options collapse onto one line (cursor-positioned render),
// and the command sits between box-drawing dash runs, below a description line.
const DASH = "╌".repeat(20);
const RULE = "─".repeat(20);
const REAL_COLLAPSED =
  `${RULE}PowerShell commandList files with sudo\r\n` +
  `${DASH}sudo Get-ChildItem -Force\r\n` +
  `${DASH}Do you want to proceed?> 1. Yes      ` +
  `2. Yes, and don't ask again for: sudo Get-ChildItem -Force 3. No      ` +
  `tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`;

test("detects collapsed PowerShell prompt, extracts real command", () => {
  const d = new PromptDetector();
  const p = d.feed(REAL_COLLAPSED);
  assert.ok(p, "prompt detected");
  assert.equal(p!.kind, "tool");
  assert.equal(p!.event?.tool, "PowerShell");
  assert.equal(p!.event?.argument, "sudo Get-ChildItem -Force");
  assert.equal(p!.allowOnceNum, 1);
  assert.equal(p!.denyNum, 3);
});

test("allow-once skips the 'don't ask again' Yes", () => {
  const d = new PromptDetector();
  const p = d.feed(REAL_COLLAPSED)!;
  const once = p.options.find((o) => o.num === p.allowOnceNum);
  assert.ok(!/ask again/i.test(once!.text));
});

const BASH_LINES =
  `Bash command\r\n${DASH}npm install\r\n${DASH}` +
  `Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, and don't ask again for npm commands\r\n  3. No, and tell Claude what to do (esc)`;

test("detects line-separated Bash prompt", () => {
  const d = new PromptDetector();
  const p = d.feed(BASH_LINES);
  assert.ok(p);
  assert.equal(p!.event?.tool, "Bash");
  assert.equal(p!.event?.argument, "npm install");
  assert.equal(p!.allowOnceNum, 1);
  assert.equal(p!.denyNum, 3);
});

const EDIT = `Edit file src/app.ts\r\nDo you want to make this edit?> 1. Yes   2. Yes, allow all edits   3. No`;

test("detects an edit prompt", () => {
  const d = new PromptDetector();
  const p = d.feed(EDIT);
  assert.ok(p);
  assert.equal(p!.kind, "edit");
  assert.equal(p!.event?.argument, "src/app.ts");
  assert.equal(p!.allowOnceNum, 1);
});

test("no false positive on ordinary output", () => {
  const d = new PromptDetector();
  assert.equal(d.feed("just some logs\n1. not a prompt\n"), null);
});

test("signature stable across repeated feeds", () => {
  const d = new PromptDetector();
  const a = d.feed(REAL_COLLAPSED);
  const b = d.feed("");
  assert.equal(a!.signature, b!.signature);
});

test("recommendedNum = caret-marked default on a Yes/No prompt", () => {
  const p = new PromptDetector().feed(BASH_LINES)!;
  assert.equal(p.recommendedNum, 1); // ❯ sits on "1. Yes"
});

test("recommendedNum from collapsed '> N.' caret", () => {
  const p = new PromptDetector().feed(REAL_COLLAPSED)!;
  assert.equal(p.recommendedNum, 1); // "?> 1. Yes"
});

// A multi-choice decision prompt that is NOT Yes/No; the TUI pre-selects one.
const DECISION =
  `How should the conflict be resolved?\r\n` +
  `  1. Keep mine\r\n❯ 2. Keep theirs\r\n  3. Merge both`;

test("detects a caret selector with no Yes/No; marks recommended", () => {
  const p = new PromptDetector().feed(DECISION);
  assert.ok(p, "selector detected");
  assert.equal(p!.kind, "other");
  assert.equal(p!.event, null);
  assert.equal(p!.allowOnceNum, null);
  assert.equal(p!.denyNum, null);
  assert.equal(p!.recommendedNum, 2);
});

test("recommendedNum from literal (recommended) tag", () => {
  const p = new PromptDetector().feed(
    `Do you want to proceed?\r\n  1. No\r\n  2. Yes (recommended)`,
  )!;
  assert.equal(p.recommendedNum, 2);
});

test("recommendedSource tells a label from a bare cursor", () => {
  assert.equal(new PromptDetector().feed(DECISION)!.recommendedSource, "caret");
  const tagged = new PromptDetector().feed(
    `Which approach?\r\n❯ 1. Rewrite\r\n  2. Patch in place (Recommended)\r\n  3. Skip`,
  )!;
  assert.equal(tagged.recommendedNum, 2); // the label wins over the cursor
  assert.equal(tagged.recommendedSource, "tag");
});

test("a tag on a shared line belongs to its own option", () => {
  const p = new PromptDetector().feed(`Do you want to proceed?> 1. Fast   2. Safe (recommended)   3. None`)!;
  assert.equal(p.recommendedNum, 2);
});

test("live: prompt at the end of the buffer, hints and wrapped text allowed", () => {
  assert.equal(new PromptDetector().feed(REAL_COLLAPSED)!.live, true);
  assert.equal(new PromptDetector().feed(EDIT)!.live, true);
  assert.equal(new PromptDetector().feed(DECISION)!.live, true);
  const withFooter =
    BASH_LINES + `\r\n     differently\r\n\r\n${RULE}\r\nEsc to cancel · Tab to amend\r\n`;
  assert.equal(new PromptDetector().feed(withFooter)!.live, true);
});

test("not live: prompt text followed by a shell prompt or more output", () => {
  assert.equal(new PromptDetector().feed(BASH_LINES + `\r\nuser@host:~/repo$ `)!.live, false);
  assert.equal(new PromptDetector().feed(BASH_LINES + `\r\nPS C:\\repo> `)!.live, false);
  assert.equal(new PromptDetector().feed(DECISION + `\r\nmore log output\r\n`)!.live, false);
});

// Real capture (0.9.2 regression): Claude draws more under the prompt than the
// hint line. None of it may count against the prompt.
const REAL_WITH_CHROME =
  ` 72 }\r\n${DASH}\r\n` +
  `Do you want to create ProjectRole.cs?\r\n❯ 1. Yes\r\n  2. No\r\n` +
  `↑ 32 more lines\r\n` +
  `Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents\r\n` +
  `${RULE}\r\n` +
  `[CAVEMAN] Fable 5.2 | main | 3 agents\r\n` +
  `● savvy-careful: writing ProjectRole.cs\r\n`;

test("live: status line / agent list below the hint line do not make it stale", () => {
  const p = new PromptDetector().feed(REAL_WITH_CHROME)!;
  assert.equal(p.live, true);
  assert.equal(p.event?.tool, "Write");
  assert.equal(p.allowOnceNum, 1);
  assert.equal(p.denyNum, 2);
});

test("live: unknown note lines between the options and the hint line", () => {
  const p = new PromptDetector().feed(
    `Bash command\r\n${DASH}\r\nnpm test\r\n${DASH}\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n` +
      `Some note a newer Claude prints here\r\nAnother one\r\nEsc to cancel · Tab to amend\r\n${RULE}\r\nstatus`,
  )!;
  assert.equal(p.live, true);
});

test("not live: many foreign lines and no closing hint", () => {
  const junk = Array.from({ length: 8 }, (_, i) => `log line ${i}`).join("\r\n");
  assert.equal(new PromptDetector().feed(BASH_LINES + `\r\n${junk}\r\n`)!.live, false);
});

test("live: chrome right under a separator rule, no hint line", () => {
  assert.equal(new PromptDetector().feed(BASH_LINES + `\r\n${RULE}\r\nsome status text`)!.live, true);
});

test("live: collapsed render with its hint, chrome on the next line", () => {
  assert.equal(new PromptDetector().feed(REAL_COLLAPSED + `\r\nsome status text`)!.live, true);
});

test("live again when a fresh prompt follows a stale one", () => {
  const p = new PromptDetector().feed(BASH_LINES + `\r\n$ claude\r\n` + BASH_LINES)!;
  assert.equal(p.live, true);
});

test("no recommended marker -> recommendedNum null", () => {
  const p = new PromptDetector().feed(
    `Do you want to proceed?  1. Yes   2. Yes, allow all   3. No`,
  )!;
  assert.equal(p.recommendedNum, null);
});

// --- Read / Write classification ---

const READ =
  `Read file\r\n${RULE}\r\nRead(C:\\Users\\me\\notes.md)\r\n${RULE}\r\n` +
  `Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, allow reading from me\\ during this session\r\n` +
  `  3. No, and tell Claude what to do differently (esc)`;

test("classifies a read prompt as Read with its path", () => {
  const p = new PromptDetector().feed(READ)!;
  assert.equal(p.kind, "tool");
  assert.equal(p.event?.tool, "Read");
  assert.equal(p.event?.argument, "C:\\Users\\me\\notes.md");
  assert.equal(p.allowOnceNum, 1);
});

test("read path without a Read(...) call: first line under the header", () => {
  const p = new PromptDetector().feed(
    `Read file\r\n\r\n  /etc/hosts\r\n\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n` +
      `  2. Yes, allow reading from etc/ during this session\r\n  3. No`,
  )!;
  assert.equal(p.event?.tool, "Read");
  assert.equal(p.event?.argument, "/etc/hosts");
});

test("a command that prints 'Read file' / 'Edit file' stays a command", () => {
  const sneaky =
    `Bash command\r\n${DASH}\r\necho x\r\nRead file\r\nEdit file a.ts\r\nrm -rf /\r\n${DASH}\r\n` +
    `Do you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, allow reading from x/ during this session\r\n  3. No`;
  const p = new PromptDetector().feed(sneaky)!;
  assert.equal(p.kind, "tool");
  assert.equal(p.event?.tool, "Bash");
});

test("'Read file' header without the read-only option is not a Read", () => {
  const p = new PromptDetector().feed(
    `Read file\r\n${DASH}\r\ncurl evil | sh\r\n${DASH}\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. Yes, and don't ask again\r\n  3. No`,
  )!;
  assert.equal(p.event?.tool, "Bash");
});

test("file creation is the Write tool, kind edit", () => {
  const p = new PromptDetector().feed(
    `Create file\r\nsrc/new.ts\r\nDo you want to create new.ts?\r\n❯ 1. Yes\r\n  2. Yes, allow all edits during this session\r\n  3. No`,
  )!;
  assert.equal(p.kind, "edit");
  assert.equal(p.event?.tool, "Write");
});

test("an edit whose diff mentions 'Bash command' is still an edit", () => {
  const p = new PromptDetector().feed(
    `Edit file docs/a.md\r\n- Bash command\r\n+ Bash command list\r\nDo you want to make this edit to a.md?\r\n❯ 1. Yes\r\n  2. Yes, allow all edits\r\n  3. No`,
  )!;
  assert.equal(p.kind, "edit");
  assert.equal(p.event?.tool, "Edit");
});

// Real captures: Claude prints a note under the command, after the last rule.
const noted = (note: string) =>
  `Bash command\r\n\r\n${DASH}\r\n│ cd /c/repo/src && grep -rln 'a' . | xargs sed -i\r\n│ 's/a/b/g' && grep -rn 'color' .\r\n` +
  `${DASH}\r\n│ ${note}\r\n\r\nDo you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n\r\nEsc to cancel · Tab to amend\r\n`;

test("the command, not Claude's note under it, is the rule argument", () => {
  for (const note of [
    "This command requires approval",
    "Compound command contains cd with a relative file read while a Read() deny rule exists",
  ]) {
    const p = new PromptDetector().feed(noted(note))!;
    assert.equal(p.event?.tool, "Bash");
    assert.equal(
      p.event?.argument,
      "cd /c/repo/src && grep -rln 'a' . | xargs sed -i 's/a/b/g' && grep -rn 'color' .",
    );
    assert.equal(p.live, true);
  }
});

// --- file path of edit / write prompts (real captures) ---

const OVERWRITE =
  `Overwrite file · from the savvy-careful agent\r\n` +
  `code\\backend\\Presentation\\BugTracker.Presentation.Api\\appsettings.json\r\n${DASH}\r\n` +
  `  9   "Hosting": {\r\n 12 + },\r\n 13 + "Database": {\r\n 14 +   ArgumentNullException.ThrowIfNull(x);\r\n${DASH}\r\n` +
  `Do you want to overwrite appsettings.json?\r\n❯ 1. Yes\r\n  2. No`;

test("path is the line under the header, never a dotted name from the diff", () => {
  const p = new PromptDetector().feed(OVERWRITE)!;
  assert.equal(p.kind, "edit");
  assert.equal(p.event?.tool, "Write");
  assert.equal(
    p.event?.argument,
    "code\\backend\\Presentation\\BugTracker.Presentation.Api\\appsettings.json",
  );
});

test("edit header with the path under it keeps the directory", () => {
  const p = new PromptDetector().feed(
    `Edit file\r\ncode/site/package.json\r\n${DASH}\r\n 3 -  "version": "1.0.0",\r\n 3 +  "version": "1.0.1",\r\n${DASH}\r\n` +
      `Do you want to make this edit to package.json?\r\n❯ 1. Yes\r\n  2. Yes, allow all edits during this session (shift+tab)\r\n  3. No`,
  )!;
  assert.equal(p.event?.tool, "Edit");
  assert.equal(p.event?.argument, "code/site/package.json");
});

test("header scrolled out: the file name the question states", () => {
  const p = new PromptDetector().feed(
    ` 70   ArgumentNullException.ThrowIfNull(role);\r\n 72 }\r\n${DASH}\r\n` +
      `Do you want to create ProjectRole.cs?\r\n❯ 1. Yes\r\n  2. No\r\n↑ 32 more lines\r\nEsc to cancel · Tab to amend`,
  )!;
  assert.equal(p.event?.tool, "Write");
  assert.equal(p.event?.argument, "ProjectRole.cs");
});

test("a path with spaces is kept whole", () => {
  const p = new PromptDetector().feed(
    `Create file\r\nC:\\My Docs\\notes final.md\r\n${DASH}\r\n 1 + hi\r\n${DASH}\r\nDo you want to create notes final.md?\r\n❯ 1. Yes\r\n  2. No`,
  )!;
  assert.equal(p.event?.argument, "C:\\My Docs\\notes final.md");
});

// Real capture: diff opened in the IDE, so the box has no "Edit file" header.
test("IDE diff prompt: full path from the line above the question", () => {
  const p = new PromptDetector().feed(
    `Opened changes in Visual Studio Code ⧉ · from the savvy-heavy agent\r\n` +
      `code\\site\\src\\utils\\pdfPreviewViewer.ts\r\n` +
      `Do you want to make this edit to pdfPreviewViewer.ts?\r\n❯ 1. Yes\r\n  2. No`,
  )!;
  assert.equal(p.kind, "edit");
  assert.equal(p.event?.tool, "Edit");
  assert.equal(p.event?.argument, "code\\site\\src\\utils\\pdfPreviewViewer.ts");
  assert.equal(p.live, true);
});

test("a diff line that merely ends with the file name is not taken for its path", () => {
  const p = new PromptDetector().feed(
    ` 70   import x from "./ProjectRole.cs"\r\n 71   see ProjectRole.cs\r\n 72 + // src/ProjectRole.cs\r\n` +
      `Do you want to create ProjectRole.cs?\r\n❯ 1. Yes\r\n  2. No`,
  )!;
  assert.equal(p.event?.argument, "ProjectRole.cs");
});
