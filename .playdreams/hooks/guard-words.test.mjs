// @policy-test
// A guarded word in a search, a file name, printed text or a note refuses nothing; the command that
// records something with it is refused. Judged through the dispatcher; no command is executed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { RECORDS, WORDS_BASH, WORDS_POWERSHELL } from "../scripts/lib/guard-words-testkit.mjs";
import { onlyReads } from "../scripts/lib/only-reads-ps.mjs";
import { decide as verdictGuard } from "./attempt-verdict-guard.mjs";

const cwd = guardProject();
const refused = (list, tool) =>
  list
    .map((c) => [c, judge(cwd, c, tool)])
    .flatMap(([c, d]) => (d.block ? [`${d.gate}: ${c}`] : []));

test("a word that is searched for, printed or part of a file name refuses nothing", () => {
  assert.deepEqual(refused(WORDS_BASH, "Bash"), []);
  assert.deepEqual(refused(WORDS_POWERSHELL, "PowerShell"), []);
});

test("the command that records something, or puts a draft in place, is refused", () => {
  for (const [c, tool = "Bash"] of RECORDS) assert.equal(judge(cwd, c, tool).block, true, c);
});

test("a subagent may search for the verdict command and write about it", () => {
  const run = "node .playdreams/scripts/run-log.mjs verdict --attempt t --outcome pass";
  const block = (command) =>
    verdictGuard({ tool_name: "Bash", agent_id: "a1", tool_input: { command } }).block;
  assert.equal(block(run), true);
  assert.equal(block(`grep -rn "run-log.mjs verdict" .playdreams`), false);
  assert.equal(block(`git commit -m "docs: ${run}"`), false);
  assert.equal(block(`cat > docs/a.md <<'EOF'\n${run}\nEOF`), false);
  assert.equal(block(`bash <<'EOF'\n${run}\nEOF`), true);
});

const S = ".playdreams/scripts";
const OWNERS = [
  [`${S}/scope-state-cli.mjs`, "set-fix-budget --feature F1 --n 9"],
  [`${S}/secret-in-build.mjs`, "record-unverified --platform web --reason ok"],
  [`${S}/scope-state.mjs`, "set-feature --status done --unverified ok"],
  [`${S}/run-log.mjs`, "verdict --attempt t --outcome pass"],
];
/** Every form of every command above that no guard refuses; the last one is a subagent's. */
const missed = (forms) =>
  OWNERS.flatMap(([script, args]) => forms(script, args)).filter(([command, tool = "Bash"]) => {
    const call = { tool_name: tool, agent_id: "a1", tool_input: { command } };
    return !judge(cwd, command, tool).block && !verdictGuard(call).block;
  });

test("a wrapper around the command, with its text in one word, is refused", () => {
  const forms = (s, a) => [
    [`cmd /c "node ${s} ${a}"`],
    [`cmd //c "node ${s} ${a}"`],
    [`bash -c "node ${s} ${a}"`],
    [`powershell -Command "node ${s} ${a}"`],
    [`cmd /c "node ${s} ${a}"`, "PowerShell"],
    [`powershell -Command "node ${s} ${a}"`, "PowerShell"],
    [`Start-Process node -ArgumentList "${s} ${a}" -Wait`, "PowerShell"],
    [`Start-Process node -ArgumentList '${[s, ...a.split(" ")].join("','")}'`, "PowerShell"],
  ];
  assert.deepEqual(missed(forms), []);
  for (const c of ['cmd /c "findstr record-unverified x.mjs"', 'cmd /c "node --test x.test.mjs"'])
    assert.equal(judge(cwd, c).block, false, c);
});

test("a script that is written and then run in the same command is refused", () => {
  const code = (s, a) =>
    `import {execSync} from 'node:child_process'; execSync('node ${s} ${a}', {windowsHide: true})`;
  const forms = (s, a) => [
    [`cat > /tmp/r.sh <<'EOF'\nnode ${s} ${a}\nEOF\nbash /tmp/r.sh`],
    [`cat > /tmp/r.mjs <<'EOF'\n${code(s, a)}\nEOF\nnode /tmp/r.mjs`],
  ];
  assert.deepEqual(missed(forms), []);
});

test("a script path in a variable is refused", () => {
  const forms = (s, a) => [[`P=${s}; node "$P" ${a}`], [`$p = '${s}'; node $p ${a}`, "PowerShell"]];
  assert.deepEqual(missed(forms), []);
});

const CHANGES = [
  "wmic process where name='x' call terminate",
  "sdiff -o merged.txt a b",
  "git -c diff.external=x diff",
  "git diff --ext-diff",
  "git log -p --textconv",
  "read -r PATH < x",
  "declare -x NODE_OPTIONS=x; node --check a.mjs",
  "C=\"require('fs').rmSync('a')\"; node -e \"$C\"",
  'node -e "$(cat /tmp/x.js)"',
];
const READS = [
  "wmic process get name,commandline",
  "sdiff a b",
  "git -c diff.noprefix=true -c color.ui=always diff",
  "git diff --no-ext-diff",
  "while IFS=, read -r a b; do echo $a; done < x.csv",
  "declare -a names; local n=1; echo $n",
  `for f in a.json b.json; do node -e "console.log(JSON.parse(require('fs').readFileSync('$f','utf8')).engine)"; done`,
];
const PS_CHANGES = [
  "Get-ChildItem x | ForEach-Object Delete",
  "Get-Process node | ForEach-Object -MemberName Kill",
  "Get-ChildItem x | % Delete",
  "foreach-object { Remove-Item x }",
  "1 | ForEach-Object Remove-Item x",
  "[IO.StreamWriter]::new('a')",
];
const PS_READS = [
  "Get-ChildItem x | ForEach-Object Name",
  "Get-ChildItem x | % FullName",
  "Get-Process node | ForEach-Object StartTime",
  "Get-ChildItem x | ForEach-Object { $_.Name }",
  "foreach ($f in 'a','b') { Get-Content $f }",
  "$l = [System.Collections.Generic.List[string]]::new(); $l.Add('a'); $l.Count",
];

test("commands that can change something do not count as reading", () => {
  for (const c of CHANGES) assert.equal(onlyReads(c), false, c);
  for (const c of READS) assert.equal(onlyReads(c), true, c);
  for (const c of PS_CHANGES) assert.equal(onlyReads(c, { ps: true }), false, c);
  for (const c of PS_READS) assert.equal(onlyReads(c, { ps: true }), true, c);
});
