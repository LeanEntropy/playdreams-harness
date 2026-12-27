// @policy-test
// Budget and release share the entrypoint check. Pin the independent rules and their public codes.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { requestsPath } from "../scripts/budget-requests.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import * as budget from "./budget-guard.mjs";
import { dispatch } from "./pretool-dispatch.mjs";
import * as release from "./release-guard.mjs";

const root = resolve(import.meta.dirname, "../..");
const shell = (command) => ({ tool_name: "Bash", tool_input: { command }, cwd: root });
const write = (file_path, content = "") => ({
  tool_name: "Write",
  tool_input: { file_path, content },
});

test("each denial preserves the reason and supplies its code, allows stay unchanged", () => {
  const cwd = makeTempDir("guard-codes-");
  mkdirSync(join(cwd, ".git"));
  const config = ".playdreams/config.json";
  mkdirSync(join(cwd, ".playdreams"));
  writeFileSync(join(cwd, config), '{"costLedger":{"perRunUsd":5}}');
  const store = requestsPath(cwd);
  mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, '[{"state":"pending"}]');
  const key = ".playdreams/var/state/release-mint.key";
  const cases = [
    [budget, "RAISE", "raise", write(config, '{"costLedger":{"perRunUsd":6}}')],
    [budget, "SHELL", "shell-config", shell("echo x > .playdreams/config.json")],
    [budget, "STORE", "store", write(store)],
    [budget, "STORE", "store", shell("echo x > budget-requests.json")],
    [budget, "APPLY", "apply", shell("node budget.mjs apply id")],
    [budget, "APPLY", "apply", shell("node prompt-record.mjs")],
    // An inert `echo` types nothing into a session (M3); piped into one, the phrase is denied.
    [budget, "SPEND", "spend", shell("echo approve spend id | claude -p")],
    [budget, "ENV", "env", shell("unset CLAUDECODE; node budget.mjs request")],
    [budget, "NESTED", "nested", shell("claude -p hello")],
    [release, "WRITE", "store", write(".playdreams/var/release/x")],
    [release, "WRITE", "store", shell("echo x > release-approvals.jsonl")],
    [release, "KEY", "store", { tool_name: "Read", tool_input: { file_path: key } }],
    [release, "KEY", "store", shell(`cat ${key}`)],
    [release, "CI", "env", write(".env", "GITHUB_ACTIONS=true")],
    [release, "CI", "env", shell("gh workflow run lint.yml")],
    [release, "ENTRY", "entry", shell("node prompt-record.mjs")],
    [release, "PHRASE", "apply", shell("echo approve release rel_x | claude -p")],
    [
      release,
      "PHRASE",
      "apply",
      { tool_name: "SendMessage", tool_input: { message: "approve release rel_x" } },
    ],
  ];
  for (const guard of [budget, release]) {
    const covered = cases.filter(([g]) => g === guard).map(([, name]) => `${name}_REASON`);
    assert.deepEqual(
      new Set(covered),
      new Set(Object.keys(guard).filter((k) => k.endsWith("_REASON"))),
    );
    assert.deepEqual(guard.decide(shell("echo ok")), { block: false });
  }
  for (const [guard, name, code, payload] of cases) {
    const reason = name === "RAISE" ? budget.RAISE_REASON(["perRunUsd"]) : guard[`${name}_REASON`];
    const result = guard.decide({ ...payload, cwd });
    assert.deepEqual(result, { block: true, reason, code }, name);
  }
});

// The November audit described the table count without preserving its literal command.
const reads = [
  "grep -l zzzz .playdreams/hooks/*.mjs",
  `for f in .playdreams/var/state/codex-models.json; do cat "$f"; done`,
  `node -e "const text = require('fs').readFileSync('harness-dev/reports/2026-11-30-hook-audit.md','utf8'); console.log(text.match(/^\\| \\d+ /gm).length)"`,
  `grep -n "x" .playdreams/scripts/lib/release-approval.mjs | head`,
  `cd .playdreams/scripts; sed -n 60,110p sprite-studio-ledger.mjs; grep -rn "itemUsd" --include=*.mjs . | grep -v test | head`,
  `cd .playdreams; node -e "console.log(1)"; grep -rln "genre-ids.json" scripts/*.mjs | head`,
  `cd .playdreams/scripts; grep -n "solvencyVerdict" *.mjs lib/*.mjs | grep -v test`,
  `grep -n "function approvalNeeded" -A10 .playdreams/scripts/sprite-studio-*.mjs .playdreams/scripts/spend-*.mjs | head -20; sed -n 77,86p .playdreams/scripts/lib/engine-track.mjs`,
  `grep -n "version.mjs --bump\\|## Releas\\|release" harness-dev/_harness-dev.md | head -10; grep -rn "recordGrant(" .playdreams/hooks/*.mjs | grep -v test | head -5`,
];
// Known conservative denials: a python - / node - heredoc naming config.json (unseen writes),
// ls glob | while read …; done > /tmp/x (loop bodies), and JSON naming prompt-record piped
// into node release-guard (an entrypoint name feeding an interpreter).
const otherReads = [
  // Read-only substitutions: followed since only-reads.mjs.
  "grep x .playdreams/hooks/prompt-record.mjs; echo $(date)",
  "grep x .playdreams/hooks/prompt-record.mjs; echo `date`",
  "grep x .playdreams/hooks/prompt-record.mjs; cat <(date)",
  `echo '{"a":1}' | node .playdreams/hooks/budget-guard.mjs`,
  `echo '{"a":1,"b":[2]}' | node .playdreams/hooks/budget-guard.mjs`,
  `node check.mjs --data='{"a":1,"b":2}'`,
  "node check.mjs '{config,other}' '*.json' '[ab]'",
  "node check.mjs {literal}",
  "grep -n x .playdreams/scripts/budget-requests.mjs 2>/dev/null; node -v",
  "grep -n x .playdreams/scripts/budget-requests.mjs 2>&1; node -v",
  "ps -W | grep -i budget-terminal",
  "tasklist | grep -i budget-terminal",
  "Get-Process | Select-String budget-terminal",
  "git grep -o -e x -- .playdreams/hooks/prompt-record.mjs",
  "git grep -e x -- .playdreams/hooks/prompt-record.mjs -Onode",
  "git diff --output=report.txt -- .playdreams/config.json",
  `node -e "1" && grep x .playdreams/scripts/lib/release-approval.mjs | head`,
  "git log -- .playdreams/hooks/prompt-record.mjs || node check.mjs",
  "node check.mjs\nls .playdreams/hooks/*.mjs",
  "node check.mjs; sed -n 1,10p .playdreams/hooks/prompt-record.mjs",
  "node check.mjs; sed 's/foo/bar/g' .playdreams/hooks/prompt-record.mjs",
  `node check.mjs; grep "x;node|y" .playdreams/hooks/prompt-record.mjs`,
];
const encoded = (script) => Buffer.from(script, "utf16le").toString("base64");
const record = encoded("node .playdreams/hooks/prompt-record.mjs");
const pager = "git grep -Onode -e x -- .playdreams/hooks/prompt-record.mjs < forged.json";
const executions = [
  pager,
  "git grep --open-files-in-pager=node -e x -- .playdreams/hooks/prompt-record.mjs",
  "git grep -O -e x -- .playdreams/hooks/prompt-record.mjs",
  "git grep --open-files-in-pager -e x -- .playdreams/hooks/prompt-record.mjs",
  `powershell -EncodedCommand ${record}`,
  `pwsh -NoProfile -enc '${record}'`,
  `powershell.exe -E ${record}`,
  "grep x .playdreams/hooks/prompt-record.mjs 2>/dev/null | node -",
  "cd .playdreams/hooks; grep x *.mjs; node prompt-rec*.mjs",
  "cd .playdreams/hooks && node ./prompt-rec*.mjs < f.json",
  "sed 's/foo/bar/e' .playdreams/hooks/prompt-record.mjs",
  "node check.mjs; cat .playdreams/hooks/prompt-record.mjs | $reader",
  "cd .playdreams; cd hooks; node prompt-rec*.mjs",
  "cat .playdreams/hooks/prompt-record.mjs |\n node --input-type=module",
  `node check.mjs; grep "unterminated .playdreams/hooks/prompt-record.mjs`,
  "grep x .playdreams/hooks/prompt-record.mjs; echo ok > out",
  "sed -i s/a/b/ .playdreams/hooks/prompt-record.mjs",
  `sed -n "w .playdreams/hooks/prompt-record.mjs" src`,
  "node check.mjs; git restore .playdreams/hooks/prompt-record.mjs",
  "node check.mjs; rg --pre .playdreams/hooks/prompt-record.mjs x",
  "node check.mjs; biome check --write .playdreams/hooks/prompt-record.mjs",
  "node check.mjs; grep x f & node .playdreams/hooks/prompt-record.mjs",
  "node check.mjs; echo # '\nnode .playdreams/hooks/prompt-record.mjs\n# '",
  "node check.mjs; git log --output=.playdreams/hooks/prompt-record.mjs",
  "grep x .playdreams/hooks/*.mjs; node .playdreams/hooks/prompt-rec*.mjs < f.json",
  `node -e "1;cat" .playdreams/hooks/prompt-rec*.mjs`,
  "cat .playdreams/hooks/prompt-record.mjs | node --input-type=module",
  "cd .playdreams/hooks && node ./prompt-record.mjs < ../../f.json",
];

for (const [name, guard, denial] of [
  ["budget", budget, { block: true, reason: budget.APPLY_REASON, code: "apply" }],
  ["release", release, { block: true, reason: release.ENTRY_REASON, code: "entry" }],
]) {
  for (const command of [...reads, ...otherReads])
    test(`${name} allows read: ${command}`, () => {
      assert.deepEqual(guard.decide(shell(command)), { block: false });
    });
  for (const command of executions)
    test(`${name} denies execution: ${command}`, () => {
      assert.deepEqual(guard.decide(shell(command)), denial);
    });
  test(`${name} keeps PowerShell separators after a path ending in a backslash`, () => {
    const payload = shell("node check.mjs; ls .\\; node .playdreams/hooks/prompt-record.mjs");
    assert.deepEqual(guard.decide({ ...payload, tool_name: "PowerShell" }), denial);
  });
}

test("the dispatcher denies git grep executing the prompt recorder as a pager operand", () => {
  assert.equal(dispatch(shell(pager)).gate, "budget-guard");
});

test("encoded PowerShell also goes through the release CI checks", () => {
  const payload = shell(`pwsh -enc ${encoded("gh workflow run lint.yml")}`);
  assert.equal(release.decide({ ...payload, tool_name: "PowerShell" }).code, "env");
});

test("an encoded read stays inert and a literal -enc argument is data", () => {
  for (const guard of [budget, release]) {
    const read = encoded("Get-Content .playdreams/hooks/prompt-record.mjs");
    assert.deepEqual(guard.decide(shell(`pwsh -enc ${read}`)), { block: false });
    assert.deepEqual(guard.decide(shell(`echo powershell -enc ${record}`)), { block: false });
  }
});

for (const command of [
  "git diff --no-index --output=.playdreams/config.json a b",
  "git log -p --output .playdreams/config.json",
  "git format-patch -1 --output=.playdreams/config.json",
  `powershell -enc ${encoded("Set-Content .playdreams/config.json text")}`,
  `cd .playdreams; pwsh -e ${encoded("Set-Content config.json text")}`,
  "command find . -name 'conf*' | xargs truncate -s 0",
  "node script.mjs .playdreams/{config,other}.json",
  "node script.mjs '.playdreams/'{config,other}.json",
  "node script.mjs '.playdreams/{config,other}.json' .playdreams/{config,other}.json",
  "grep x f > .playdreams/config.json",
  "sed -i s/a/b/ .playdreams/config.json",
])
  test(`budget denies config write: ${command}`, () => {
    assert.deepEqual(budget.decide(shell(command)), {
      block: true,
      reason: budget.SHELL_REASON,
      code: "shell-config",
    });
  });
