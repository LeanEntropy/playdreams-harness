// budget-guard: an agent may lower a spend limit, never raise one or turn it off, through Edit,
// Write or the shell; reads pass; the request store and the apply paths are the human's.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { spendCaps } from "../scripts/spend-limits.mjs";
import { decide } from "./budget-guard.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const TEXT = `{
  "mode": "cli",
  "costLedger": {
    "monthlyBudgetUsd": 10,
    "perRunUsd": 5
  }
}
`;
function project(text = TEXT) {
  const cwd = makeTempDir("budget-guard-");
  mkdirSync(join(cwd, ".playdreams"), { recursive: true });
  writeFileSync(join(cwd, ".playdreams", "config.json"), text);
  return cwd;
}
const CFG = ".playdreams/config.json";
const edit = (cwd, old_string, new_string, file = CFG) =>
  decide({
    tool_name: "Edit",
    cwd,
    tool_input: { file_path: join(cwd, file), old_string, new_string },
  });
const shell = (cwd, command, tool = "Bash") =>
  decide({ tool_name: tool, cwd, tool_input: { command } });

test("Edit: a raise or an off is denied, a lower passes, other keys pass", () => {
  const cwd = project();
  const up = edit(cwd, '"monthlyBudgetUsd": 10', '"monthlyBudgetUsd": 50');
  assert.equal(up.block, true);
  assert.match(up.reason, /monthlyBudgetUsd/);
  assert.match(up.reason, /budget\.mjs request/, "points to the request flow");
  assert.equal(edit(cwd, '"monthlyBudgetUsd": 10', '"monthlyBudgetUsd": null').block, true);
  assert.equal(edit(cwd, '"perRunUsd": 5', '"perRunUsd": 9').block, true);
  assert.equal(edit(cwd, '"monthlyBudgetUsd": 10', '"monthlyBudgetUsd": 4').block, false);
  assert.equal(edit(cwd, '"mode": "cli"', '"mode": "full"').block, false);
  // Removing the block restores the (higher) defaults for a lowered key: that is a raise too.
  const cut = edit(cwd, `"monthlyBudgetUsd": 10,\n    `, "");
  assert.equal(cut.block, false, "monthly 10 -> default 10 is not a raise");
  assert.equal(edit(cwd, '"perRunUsd": 5', '"perRunUsd": "x"').block, false, "x reads as default");
});

test("Write: only the owner can set the first budget, even below the default", () => {
  const cwd = project("{}");
  const file_path = join(cwd, CFG);
  const content = '{"costLedger":{"perRunUsd":1}}';
  const result = decide({ tool_name: "Write", cwd, tool_input: { file_path, content } });
  assert.equal(result.block, true);
  assert.equal(result.code, "raise");
  assert.match(result.reason, /first budget/i);
  assert.match(result.reason, /approve <code>/);
  assert.equal(spendCaps(cwd, {}).configCode, "BUDGET_NOT_SET");
  // The owner can set the budget directly in their editor, outside the agent hook.
  writeFileSync(file_path, content);
  assert.equal(spendCaps(cwd, {}).configCode, undefined);
  assert.equal(spendCaps(cwd, {}).perRunUsd, 1);
});

test("Write: the whole file, compared limit by limit", () => {
  const cwd = project();
  const write = (content) =>
    decide({ tool_name: "Write", cwd, tool_input: { file_path: join(cwd, CFG), content } });
  assert.equal(write(TEXT.replace("10", "100")).block, true);
  assert.equal(write(TEXT.replace("10", "2")).block, false);
  assert.equal(write('{"mode":"cli"}').block, false, "dropping the block: defaults, no raise here");
  assert.equal(write('{"costLedger": {"monthlyBudgetUsd": 11').block, true, "unparseable + limit");
  const multi = decide({
    tool_name: "MultiEdit",
    cwd,
    tool_input: {
      file_path: join(cwd, CFG),
      edits: [{ old_string: '"perRunUsd": 5', new_string: '"perRunUsd": 50' }],
    },
  });
  assert.equal(multi.block, true);
});

test("Bash / PowerShell: writes to config.json are denied, reads pass", () => {
  const cwd = project();
  const denied = [
    `node -e "require('fs').writeFileSync('.playdreams/config.json', '{}')"`,
    `echo '{}' > .playdreams/config.json`,
    `sed -i 's/10/99/' .playdreams/config.json`,
    `cp /tmp/x.json .playdreams/config.json`,
    `jq '.costLedger.perRunUsd=99' .playdreams/config.json | tee .playdreams/config.json`,
    `git checkout -- .playdreams/config.json`,
    `python -c "import json; json.dump({}, open('.playdreams/config.json','w'))"`,
  ];
  for (const c of denied) assert.equal(shell(cwd, c).block, true, c);
  assert.equal(shell(cwd, `Set-Content .playdreams/config.json '{}'`, "PowerShell").block, true);
  const allowed = [
    "cat .playdreams/config.json",
    "jq .costLedger .playdreams/config.json",
    "grep -n costLedger .playdreams/config.json",
    "git diff .playdreams/config.json",
    "cat .playdreams/config.json > /tmp/copy.json",
    "npm run build",
    `node -e "require('fs').writeFileSync('dev/tools/out.json','{}')"`,
    // M3: inline code with no write-capable construct only reads the literals it names.
    `node -e "console.log(JSON.parse(require('fs').readFileSync('.playdreams/config.json','utf8')).costLedger)"`,
  ];
  for (const c of allowed) assert.equal(shell(cwd, c).block, false, c);
  // An inline interpreter script that names the config AND can write is denied: never parsed.
  for (const c of [
    `node -e "process.getBuiltinModule('fs').writeFileSync('.playdreams/config.json','{}')"`,
    `node -e "module._load('fs').writeFileSync('.playdreams/config.json','{}')"`,
    `python -c "__import__('json').dump({}, open('.playdreams/config.json', m))"`,
    `python -c "import os; getattr(os,'replace')('x', '.playdreams/config.json')"`,
    `ruby -e "File.write('.playdreams/config.json','{}')"`,
    `pwsh -Command "[IO.File]::WriteAllText('.playdreams/config.json','{}')"`,
  ])
    assert.equal(shell(cwd, c).block, true, c);
});

test("Bash: judged on write targets, not on a mention of config.json", () => {
  const cwd = project();
  const allowed = [
    // field false positive: a sed on another file whose text names the config
    `sed -i 's|.playdreams/config.json|.playdreams/config.local.json|' dev/tools/patch-audit/run.mjs`,
    `grep -rn ".playdreams/config.json" dev/tools && sed -i 's/a/b/' dev/tools/x.mjs`,
    `cat > dev/tools/README.md <<'MD'\nreads .playdreams/config.json\nMD`,
    `cp .playdreams/config.json /tmp/config-backup.json`,
    `echo ok > dev/tools/config.json`,
  ];
  for (const c of allowed) assert.equal(shell(cwd, c).block, false, c);
  const denied = [
    `sed -i -e 's/10/99/' dev/tools/x.mjs .playdreams/config.json`,
    `cd .playdreams && sed -i s/10/99/ config.json`,
    `Copy-Item x.json -Destination .playdreams/config.json`,
    `bash -c "cp /tmp/x.json .playdreams/config.json"`,
    `cat $(cp /tmp/x.json .playdreams/config.json)`,
  ];
  for (const c of denied) assert.equal(shell(cwd, c).block, true, c);
});

test("security review: the effective directory is tracked through every cd", () => {
  const cwd = project();
  const denied = [
    "Push-Location .playdreams; Set-Content config.json '{}'",
    "cd dev; cd ../.playdreams; sed -i s/10/99/ config.json",
    "cd foo && cd ../.playdreams && cp /tmp/x.json config.json",
    "Set-Location -Path .playdreams; Copy-Item x.json config.json",
    "sl .playdreams; echo '{}' > config.json",
    // tracking lost (variable / popd / subshell): any config.json target denies
    "cd $DIR && sed -i s/10/99/ config.json",
    "pushd .playdreams && popd && sed -i s/1/2/ config.json",
    "(cd /tmp) ; sed -i s/1/2/ .playdreams/config.json",
    // a pipe feeding a writer
    "echo .playdreams/config.json | xargs cp /tmp/x.json",
  ];
  for (const c of denied) assert.equal(shell(cwd, c).block, true, c);
  const allowed = [
    "cd dev/tools && sed -i s/a/b/ x.mjs",
    "cd .playdreams && cat config.json",
    "cd dev/tools && echo ok > notes.md",
  ];
  for (const c of allowed) assert.equal(shell(cwd, c).block, false, c);
});

test("security review: prefixed / grouped / eval'd cds, PowerShell $( ) and the backstop", () => {
  const cwd = project();
  const denied = [
    "builtin cd .playdreams; sed -i s/10/99/ config.json",
    "command cd .playdreams && cp /tmp/x.json config.json",
    "env X=1 cd .playdreams; touch config.json",
    "FOO=1 cd .playdreams; touch config.json",
    "{ cd .playdreams; }; sed -i s/10/99/ config.json",
    "if true; then cd .playdreams; fi; sed -i s/10/99/ config.json",
    "! cd .playdreams; touch config.json",
    "time cd .playdreams; touch config.json",
    `eval "cd .playdreams"; sed -i s/10/99/ config.json`,
    "$(Set-Location .playdreams); Set-Content config.json '{}'",
    // backstop: uncertain parse + a mention of the file
    "./tune.sh .playdreams/config.json",
    `node -e "require('fs').writeFileSync(process.argv[1],'{}')" .playdreams/config.json`,
    `python -c "import os; os.system('cp x .playdreams/config.json')"`,
    `cat "$(cp /tmp/x.json .playdreams/config.json)"`,
    `node -e "const fs=require('fs'); fs['writeFileSync']('.playdreams/config.json','{}')"`,
    `node -e "const fs=require('fs'); fs.writeSync(fs.openSync('.playdreams/config.json','w'),'{}')"`,
  ];
  for (const c of denied) assert.equal(shell(cwd, c).block, true, c);
  const allowed = [
    "npx jest --config jest.config.json",
    "find dev/tools/patch-audit -name '*.json'",
    "git show HEAD:.playdreams/config.json | head -20",
    `grep -n "costLedger" .playdreams/config.json 2>/dev/null | head`,
  ];
  for (const c of allowed) assert.equal(shell(cwd, c).block, false, c);
});

test("the request store, budget apply and the approval phrase are the human's", () => {
  const cwd = project();
  const store = ".playdreams/var/jen/sprite-studio/budget-requests.json";
  const w = decide({
    tool_name: "Write",
    cwd,
    tool_input: { file_path: join(cwd, store), content: "{}" },
  });
  assert.equal(w.block, true);
  assert.equal(shell(cwd, `echo x >> ${store}`).block, true);
  const apply = shell(
    cwd,
    "node .playdreams/scripts/budget.mjs apply --request bgt_0123456789abcdef",
  );
  assert.equal(apply.block, true, "budget apply: denied for an agent in every permission mode");
  assert.match(apply.reason, /Terminal code/);
  assert.equal(shell(cwd, `claude -p "approve budget bgt_0123456789abcdef"`).block, true);
  assert.equal(shell(cwd, `claude -p "decline budget bgt_0123456789abcdef"`).block, true);
  assert.equal(shell(cwd, `claude -p "delete budget bgt_0123456789abcdef"`).block, true);
  assert.equal(shell(cwd, "node .playdreams/scripts/budget-terminal.mjs").block, true);
  assert.equal(shell(cwd, "node .playdreams/scripts/budget.mjs history").block, false);
  assert.equal(
    shell(cwd, "node .playdreams/scripts/budget.mjs request --perRunUsd 9 --reason x").block,
    false,
  );
  assert.equal(shell(cwd, "node .playdreams/scripts/budget.mjs list").block, false);
});

test("wired into the PreToolUse dispatcher for Edit and Bash", () => {
  const cwd = project();
  const p = {
    tool_name: "Edit",
    cwd,
    tool_input: {
      file_path: join(cwd, CFG),
      old_string: '"perRunUsd": 5',
      new_string: '"perRunUsd": 50',
    },
  };
  const d = dispatch(p);
  assert.equal(d.block, true);
  assert.equal(d.gate, "budget-guard");
});
