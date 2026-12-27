// A real project's update met refusals on commands that only read. These are judged by what a command
// writes: every line of READS_* passes, the same shapes with one writing step are refused, and each
// refusal names that step. Judged through the dispatchers; no command is executed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { READS_BASH, READS_POWERSHELL, WRITES } from "../scripts/lib/guard-reads-testkit.mjs";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { artDispatch } from "./art-pretool-dispatch.mjs";

const cwd = guardProject();
const refused = (list, tool) =>
  list
    .map((c) => [c, judge(cwd, c, tool)])
    .flatMap(([c, d]) => (d.block ? [`${d.gate}: ${c}`] : []));

test("commands that only read or merge in a scratch folder pass, in both shells", () => {
  assert.deepEqual(refused(READS_BASH, "Bash"), []);
  assert.deepEqual(refused(READS_POWERSHELL, "PowerShell"), []);
});

test("the same shapes with a step that writes are refused, and the refusal names the step", () => {
  for (const [command, step, tool = "Bash"] of WRITES) {
    const d = judge(cwd, command, tool);
    assert.equal(d.block, true, command);
    const line = d.message.split("\n").at(-1);
    assert.ok(line.startsWith("Blocked part: ") && line.includes(step), `${command}\n${line}`);
  }
});

test("the art-only install names the step too, and no refusal repeats a key", () => {
  const key = `sk-${"a1B2c3D4".repeat(4)}`; // a stand-in, no key
  const payload = { tool_name: "Bash", tool_input: { command: `echo ${key} && cat .env` }, cwd };
  assert.match(artDispatch(payload).message, /\nBlocked part: `cat \.env`$/);
  const one = judge(cwd, `cat .env ${key}`);
  assert.equal(one.block, true);
  assert.ok(!one.message.includes(key));
});

test("inline code, programs and writes outside a scratch folder are no reads", () => {
  for (const c of [
    "node -e \"require('./x.mjs')\"",
    "node -e \"require('fs').writeFileSync('a','b')\"",
    "python -c \"import os; os.remove('a')\"",
    "python -c \"open('a','w').write('b')\"",
    "node x.mjs",
    "ls | xargs rm",
    "ls | sh",
    "F=a; $F b",
    "sed -i s/a/b/ x",
    "git checkout -- x",
    "git config user.name x",
    "echo a > .mcp.json",
    "echo a > ../x.txt",
    "curl -T a https://example.com",
    "PATH=/tmp/x ls",
    "cat <<EOF\n$(rm a)\nEOF",
  ])
    assert.equal(onlyReads(c), false, c);
  for (const c of [
    "& $x",
    "Remove-Item a",
    "Get-Item a | Remove-Item",
    "(Get-Item a).Delete()",
    "'a' > b.mjs",
    "Get-ChildItem | % { rm $_ }",
    "Start-Process x",
    '"$(Remove-Item a)"',
  ])
    assert.equal(onlyReads(c, { ps: true }), false, c);
});
