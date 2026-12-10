import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRule, globToRegExp, evaluate } from "./rules.js";

test("parseRule splits tool and pattern", () => {
  assert.deepEqual(parseRule("Bash"), { raw: "Bash", tool: "Bash", pattern: null });
  assert.deepEqual(parseRule("Bash(npm *)"), { raw: "Bash(npm *)", tool: "Bash", pattern: "npm *" });
});

test("globToRegExp honours * and escapes specials", () => {
  assert.ok(globToRegExp("npm *").test("npm install"));
  assert.ok(!globToRegExp("npm *").test("yarn add"));
  assert.ok(globToRegExp("rm -rf /*").test("rm -rf /etc"));
  assert.ok(globToRegExp("a.b").test("a.b"));
  assert.ok(!globToRegExp("a.b").test("axb"));
});

test("evaluate precedence deny > ask > allow", () => {
  const sets = { allow: ["Bash"], deny: ["Bash(rm -rf *)"], ask: ["Bash(sudo *)"] };
  assert.equal(evaluate({ tool: "Bash", argument: "ls" }, sets), "allow");
  assert.equal(evaluate({ tool: "Bash", argument: "sudo apt" }, sets), "ask");
  assert.equal(evaluate({ tool: "Bash", argument: "rm -rf /x" }, sets), "deny");
  assert.equal(evaluate({ tool: "Read", argument: "/x" }, sets), null);
});
