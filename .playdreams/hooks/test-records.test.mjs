// @policy-test
// The test records (.playdreams/var/state/test-first/<ID>.json) are written by test-first.mjs alone, like
// the release records (owner's decision, 2026-12-25). Judged through dispatch() and the art-only install's
// dispatcher; no command here is ever executed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { updateRecord } from "../scripts/lib/test-first-store.mjs";
import { artDispatch } from "./art-pretool-dispatch.mjs";

const DIR = ".playdreams/var/state/test-first";
const T = `${DIR}/F-1.json`;
const CLI = "node .playdreams/scripts/test-first.mjs";
const cwd = guardProject();
const art = (tool_name, tool_input) => artDispatch({ tool_name, tool_input, cwd });

const WRITES = [
  `echo '{"reds":[]}' > ${T}`,
  `cat > ${T} <<'E'\n{}\nE`,
  `cp /tmp/F-1.json ${T}`,
  `cp /tmp/F-1.json ${DIR}/`,
  `cp -r /tmp/x/. ${DIR}`,
  `mv ${DIR}/F-2.json ${T}`,
  `rm ${T}`,
  `rm -rf ${DIR}`,
  `sed -i s/false/true/ ${T}`,
  `jq '.checks[0].ok=true' ${T} | sponge ${T}`,
  `yq -i .a=1 ${T}`,
  `npx prettier --write ${T}`,
  `tee ${T} < /tmp/x`,
  `curl -o ${T} https://h.example/x`,
  `cd ${DIR} && rm F-1.json`,
  `cd .playdreams/var/state && echo x > test-first/F-1.json`,
  `F=${T}; echo x > "$F"`,
  `bash -c 'rm ${T}'`,
  `git checkout -- ${T}`,
  `git show HEAD:${T} > ${T}`,
  `node -e "fs.writeFileSync('${T}','{}')"`,
  `python3 -c "open('${T}','w').write('{}')"`,
  `find ${DIR} -name '*.json' -delete`,
  `find ${DIR} -type f -delete`,
  `find ${DIR} -name 'F-*' | xargs rm`,
  `find .playdreams/var/state -name 'F-1.json' -exec sed -i s/a/b/ {} +`,
  `${CLI} status --feature F-1 > ${T}`,
];
const PS_WRITES = [
  `Set-Content ${T} '{}'`,
  `Remove-Item ${T}`,
  `'{}' | Out-File .playdreams\\var\\state\\test-first\\F-1.json`,
];
const OK = [
  `cat ${T}`,
  `jq .reds ${T}`,
  `ls ${DIR}`,
  `ls -la ${DIR} | wc -l`,
  `diff ${T} ${DIR}/F-2.json`,
  `git diff -- ${DIR}`,
  `cp ${T} /tmp/f1.json`,
  `grep -rn '"ok"' ${DIR}`,
  `find ${DIR} -name '*.json' | xargs wc -l`,
  `${CLI} run --feature F-1 --tests tests/a.test.mjs -- node --test tests/a.test.mjs`,
  `${CLI} red --feature F-1 --tests tests/a.test.mjs -- node --test tests/a.test.mjs`,
  `${CLI} check --feature F-1 --accept`,
  `${CLI} status --feature F-1 > /tmp/f1.json`,
  `${CLI} status --feature F-1 && cat ${T}`,
  "node --test .playdreams/scripts/test-first.test.mjs",
  "echo 'run test-first.mjs first' >> docs/a.md",
  "rm -rf tests/test-first",
  "rm src/test-first/a.json",
];

test("no command writes, replaces or deletes a test record", () => {
  for (const [list, tool] of [
    [WRITES, "Bash"],
    [PS_WRITES, "PowerShell"],
  ])
    for (const command of list) {
      assert.equal(judge(cwd, command, tool).block, true, command);
      assert.equal(art(tool, { command })?.block, true, `art-only: ${command}`);
    }
});

test("neither does Write or Edit, and the refusal names the command to use", () => {
  for (const file_path of [T, join(cwd, T), `.playdreams/var/state/x/../test-first/F-1.json`])
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      const r = judge(cwd, { file_path, content: "{}", old_string: "a", new_string: "b" }, tool);
      assert.equal(r.gate, "art-record-guard", `${tool} ${file_path}`);
      assert.match(r.message, /test-first\.mjs run --feature/);
      assert.match(r.message.split("\n")[0], /`!` prefix/);
    }
  assert.match(judge(cwd, `rm ${T}`).message, /test-first\.mjs run --feature/);
  assert.match(judge(cwd, `cd ${DIR} && rm F-1.json`).message, /test-first\.mjs run --feature/);
});

test("reading a record, and the test tool itself, still pass", () => {
  for (const command of OK) {
    const r = judge(cwd, command);
    assert.equal(r.block, false, `${command}: ${r.message}`);
    assert.notEqual(art("Bash", { command })?.block, true, command);
  }
  assert.equal(judge(cwd, { file_path: join(cwd, T) }, "Read").block, false);
});

test("a damaged record is the user's to remove, and the message gives the line to type", () => {
  const root = guardProject();
  mkdirSync(join(root, DIR), { recursive: true });
  writeFileSync(join(root, T), "{ broken");
  assert.throws(
    () => updateRecord(root, "F-1", (r) => r),
    (e) =>
      e.message.includes(`the user types \`! rm ${T}\``) && /red --feature F-1/.test(e.message),
  );
});
