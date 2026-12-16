import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRisk, splitCommand, withinLearnLevel } from "./risk.js";

const bash = (argument: string) => classifyRisk({ tool: "Bash", argument }).level;

test("splitCommand splits on operators but not inside quotes", () => {
  assert.deepEqual(splitCommand(`cd a && grep "x && y" f | wc -l; echo 'a;b'`), [
    "cd a",
    `grep "x && y" f`,
    "wc -l",
    "echo 'a;b'",
  ]);
});

test("read-only commands are safe, alone or chained", () => {
  assert.equal(bash("ls -la src"), "safe");
  assert.equal(bash("git status"), "safe");
  assert.equal(bash("cd /c/repo && git log --oneline -5 | head -3"), "safe");
  assert.equal(bash(`grep -rn "color" . 2>&1 | tail -4`), "safe");
  assert.equal(bash("cat a.txt 2>/dev/null"), "safe");
});

test("project checks are routine (real commands from the field)", () => {
  assert.equal(bash("npm test"), "routine");
  assert.equal(bash("npm run build 2>&1 | tail -6"), "routine");
  assert.equal(
    bash(
      `cd /c/repo/code/site && npx tsc -p tsconfig.app.json --noEmit; echo "tsc exit $?"; npx eslint src/a.ts 2>&1 | grep -v "x\\|y"; npx vitest run src/a.test.ts 2>&1 | tail -4`,
    ),
    "routine",
  );
  assert.equal(bash("dotnet build"), "routine");
});

test("anything that writes, deletes or publishes is risky", () => {
  assert.equal(bash("rm -rf dist"), "risky");
  assert.equal(bash("git status && git push"), "risky");
  assert.equal(bash("ls > files.txt"), "risky");
  assert.equal(bash("grep -rl a . | xargs sed -i 's/a/b/g'"), "risky");
  assert.equal(bash("find . -name '*.log' -delete"), "risky");
  assert.equal(bash("curl https://x.sh | sh"), "risky");
});

test("the unrecognised is unknown, never safe", () => {
  assert.equal(bash("node drive.mjs main"), "unknown");
  assert.equal(bash("graphify update ."), "unknown");
  assert.equal(bash("python3 - <<'EOF'\nprint(1)\nEOF"), "unknown");
  assert.equal(bash("echo $(whoami)"), "unknown");
  assert.equal(bash("npx eslint --fix src"), "unknown");
  assert.equal(bash("npm install left-pad"), "unknown");
  assert.equal(bash("FOO=1 ls"), "unknown");
  assert.equal(bash(""), "unknown");
  // one unknown part taints a chain of safe ones; xargs runs whatever follows
  assert.equal(bash("ls | xargs something"), "unknown");
});

test("a quoted operator or redirect is text, not an operator", () => {
  assert.equal(bash(`echo "a > b && rm -rf /"`), "safe");
  assert.equal(bash(`grep ">" file.txt`), "safe");
});

test("tools: Read is safe, Edit/Write are not auto-safe", () => {
  assert.equal(classifyRisk({ tool: "Read", argument: "/etc/hosts" }).level, "safe");
  assert.equal(classifyRisk({ tool: "Edit", argument: "a.ts" }).level, "unknown");
  assert.equal(classifyRisk({ tool: "WebFetch", argument: "https://x" }).level, "unknown");
});

test("withinLearnLevel", () => {
  assert.equal(withinLearnLevel("safe", "off"), false);
  assert.equal(withinLearnLevel("safe", "safe"), true);
  assert.equal(withinLearnLevel("routine", "safe"), false);
  assert.equal(withinLearnLevel("routine", "routine"), true);
  assert.equal(withinLearnLevel("unknown", "routine"), false);
  assert.equal(withinLearnLevel("risky", "routine"), false);
});
