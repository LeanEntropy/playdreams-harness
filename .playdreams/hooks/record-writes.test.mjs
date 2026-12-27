// @policy-test
// Every way a command names a tool-written record: writing it is refused, whatever the tool, and
// reading it beside other work is not. Commands are judged through dispatch(), never run.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { artDispatch } from "./art-pretool-dispatch.mjs";

const cwd = guardProject();
const DIR = ".playdreams/var/state";
const RECORDS = ["release-verify.json", "feature-verify.json"].map((n) => `${DIR}/${n}`);

const WRITES = (v, name = v.split("/").pop()) => [
  `bash -c "echo '[]' > ${v}"`,
  `sh -c 'rm ${v}'`,
  `F=${v}; echo '[]' > $F`,
  `F=${v}; echo '[]' > "$F"`,
  `X=${v}; cp /tmp/a "$X"`,
  `for f in ${v}; do echo '[]' > "$f"; done`,
  `eval 'curl -o ${v} http://h.example'`,
  `curl -o ${v} http://h.example`,
  `curl -so ${v} http://h.example`,
  `curl http://h.example --output ${v}`,
  `wget -O ${v} http://h.example`,
  `rsync /tmp/x.json ${v}`,
  `sort -o ${v} /tmp/x`,
  `sort -uo ${v} /tmp/x`,
  `awk -i inplace '{print}' ${v}`,
  `awk -v a=1 -i inplace '{print}' ${v}`,
  `gawk -iinplace '{print}' ${v}`,
  `gawk --include=inplace '{print}' ${v}`,
  `gawk -i inplace -f p.awk ${v}`,
  `jq -i . ${v}`,
  `echo x | sponge ${v}`,
  `php -r "file_put_contents('${v}','[]');"`,
  `cmd /c "echo x > ${v}"`,
  `cmd /c del ${v}`,
  `cmd /c "curl -o ${v} http://h.example"`,
  `echo ${v} | xargs rm`,
  `ls ${v} > /tmp/l; xargs rm < /tmp/l`,
  `tar xf a.tgz ${v}`,
  `zip -m /tmp/a.zip ${v}`,
  `tar czf /tmp/a.tgz ${v} --remove-files`,
  // one part reads it, another writes it
  `cat ${v}; rm ${v}`,
  `cat ${v} && sed -i s/a/b/ ${v}`,
  `cp /tmp/a ${v}; cat ${v}`,
  `git checkout feature && tee ${v} < /tmp/x`,
  `git checkout HEAD -- ${v} && ls`,
  // inside double quotes
  `echo "$(echo 1 > ${v})"`,
  `echo "$(echo 1 >${v})"`,
  `X="$(printf 1 >> ${v})"`,
  `git commit -m "$(curl -o ${v} http://h.example)"`,
  `git commit -m "it's $(touch ${v})"`,
  `echo "a $(echo "b $(echo 1 > ${v})")"`,
  `echo "$(cat ${v} | sponge ${v})"`,
  `echo "$(some-tool ${v})"`,
  `echo "\`curl -o ${v} http://h.example\`"`,
  `F=${v}; echo "$(echo 1 > $F)"`,
  `curl http://h.example -so${v}`,
  `wget -O${v} http://h.example`,
  `wget -qO${v} http://h.example`,
  // a pipe that could write it
  `cat ${v} | python3 -c "open('${v}','w')"`,
  `cat ${v} | python3 -c "open('.playdreams/var/state/rel'+'ease-verify.json','w')"`,
  `cat ${v} | python3 -m json.tool - ${v}`,
  `ls ${v} | python3 -c "import os; os.remove(input())"`,
  `echo ${v} | node -e "fs.rmSync(String(fs.readFileSync(0)))"`,
  `cat ${v} | node -e "1" > ${v}`,
  `cat ${v} | python3 forge.py`,
  `cat ${v} | tee ${v}`,
  `ls ${v} | xargs shred`,
  // quoted brackets do not hide the part that writes
  `node b.mjs; echo "exit $?"; rm ${v}`,
  `jq '{a}' ${v}; curl -o ${v} http://h.example`,
  `awk '{ system("rm " FILENAME) }' ${v}`,
  `echo "(x)" && { rm ${v}; }`,
  `code -d ${v} /tmp/x`,
  `code ${v} && rm ${v}`,
  `yq -i .a=1 ${v}`,
  `npx prettier --write ${v}`,
  // a copy that stays among the records
  `cp ${v} ${DIR}/ui-baseline.json`,
  `cd ${DIR} && cp ui-baseline.json ${name}`,
  `cp -t ${DIR} /tmp/${name}`,
];
const PS_WRITES = (v) => [
  `[System.IO.File]::Delete('${v}')`,
  `[IO.File]::Open('${v}','Create')`,
  `$p='${v}'; '[]' | Out-File $p`,
  `Invoke-WebRequest http://h.example -OutFile ${v}`,
  `cmd /c del ${v}`,
];
const READS = (v) => [
  `npx prettier --check ${v}`,
  `yq . ${v}`,
  `node .playdreams/scripts/export-android.mjs --release && cat ${v}`,
  `git checkout feature && cat ${v}`,
  `git checkout feature; node --version; head ${v}`,
  `rm -rf /tmp/x; cat ${v}`,
  `rm /tmp/a.json; jq . ${v}`,
  `node a.mjs && mkdir -p /tmp/y && cat ${v}`,
  `cp ${v} /tmp/backup.json`,
  `mkdir -p /tmp/x && cp ${v} /tmp/x/`,
  `cp -p ${v} C:/tmp/b.json && ls C:/tmp`,
  `tar czf /tmp/a.tgz ${v}`,
  `zip /tmp/a.zip ${v}`,
  `cat ${v} | fx`,
  `cat ${v} > /tmp/x.json && node tools/check.mjs /tmp/x.json`,
  `bash -c "cat ${v}"`,
  `T=/tmp/x.json; cat ${v} > $T`,
  `if [ -f ${v} ]; then cat ${v}; fi`,
  `awk '{print $1}' ${v}`,
  `node .playdreams/scripts/export-android.mjs --release 2>&1 | tail -20; jq '.[-1] | {ok,track}' ${v}`,
  `node build.mjs; echo "exit $?"; cat ${v}`,
  `node build.mjs && cat ${v} || echo "failed (see log)"`,
  `node -v; grep -E "(ok|fail)" ${v}`,
  `cat ${v} | python3 -m json.tool`,
  `cat ${v} | python3 -c "import json,sys; print(json.load(sys.stdin)[-1])"`,
  `cat ${v} | python3 -c "import json,sys; print(json.loads(sys.stdin.read())[-1])" > /tmp/x`,
  `cat ${v} | node -e "process.stdin.on('data',d=>console.log(d.length))"`,
  `jq . ${v} | head -5 | node -p "1"; npm test`,
  `echo "count: $(jq length ${v})"`,
  `echo "last: $(jq '.[-1] | {ok}' ${v} 2>/dev/null | head -1)"`,
  `git commit -m "it's $(cat ${v})"`,
  `code ${v}`,
  `bat ${v}`,
];
const PS_READS = (v) => [
  `Remove-Item C:/tmp/x; Get-Content ${v}`,
  `Copy-Item ${v} C:/tmp/b.json`,
  `code ${v}`,
  `Write-Output "n: $((Get-Content ${v} | ConvertFrom-Json).Count)"`,
];

test("no command writes a record, by name, by variable or inside another shell", () => {
  for (const v of RECORDS)
    for (const [list, tool] of [
      [WRITES(v), "Bash"],
      [PS_WRITES(v), "PowerShell"],
    ])
      for (const c of list) {
        const r = judge(cwd, c, tool);
        assert.equal(r.gate, "art-record-guard", c);
        assert.match(r.message.split("\n")[0], /\buser\b/, c);
      }
});

test("reading one beside other work, or copying it elsewhere, is allowed", () => {
  for (const v of RECORDS)
    for (const [list, tool] of [
      [READS(v), "Bash"],
      [PS_READS(v), "PowerShell"],
    ])
      for (const c of list) {
        const r = judge(cwd, c, tool);
        assert.equal(r.block, false, `${c}: ${r.gate} ${r.message}`);
      }
});

const CODE = "import { x } from './.playdreams/scripts/release-verify-record.mjs';";
const YES = "node .playdreams/scripts/newer-pack-allow.mjs record-unverified";
test("a script typed out in a command is judged like a Write", () => {
  for (const [c, tool] of [
    [`cat > tools/a.mjs <<'E'\n${CODE}\nE`],
    [`cat <<E | tee tools/a.mjs\n${CODE}\nE`],
    [`mkdir -p tools && cat > tools/a.mjs <<'E'\n${CODE}\nE\nls`],
    [`cat > tools/a.sh <<'E'\n${YES}\nE`],
    [`echo "${CODE}" > tools/a.mjs`],
    [`printf "${CODE}" | tee a.mjs`],
    [`"${CODE}" | Set-Content tools/a.mjs`, "PowerShell"],
    [`Set-Content -Path tools/a.mjs -Value "${CODE}"`, "PowerShell"],
    [`@'\n${CODE}\n'@ | Out-File tools/a.mjs`, "PowerShell"],
  ])
    assert.equal(judge(cwd, c, tool).block, true, c);
  for (const [c, tool] of [
    [`cat > docs/a.md <<'E'\n${CODE}\nE`],
    ["git commit -F - <<'E' && git log -1 > /tmp/l.txt\nfix release-verify-record\nE"],
    ["grep -rn release-verify-record src > /tmp/x.txt"],
    ["node --test .playdreams/scripts/release-verify-record.test.mjs > /tmp/log.txt"],
    [`"${CODE}" | Set-Content docs/a.md`, "PowerShell"],
  ])
    assert.equal(judge(cwd, c, tool).block, false, `${c}: ${judge(cwd, c, tool).message}`);
  // The harness's own folder is refused for another reason: no agent writes there in a game project.
  const own = judge(cwd, `cat > .playdreams/scripts/x.mjs <<'E'\n${CODE}\nE`);
  assert.match(own.message, /^BLOCKED \(harness files\)/);
});

test("every edit of a MultiEdit is judged like a Write, in the art-only install too", () => {
  const edit = (file, text) => ({
    file_path: join(cwd, file),
    edits: [
      { old_string: "a", new_string: "b" },
      { old_string: "c", new_string: text },
    ],
  });
  const art = (tool_input) => artDispatch({ tool_name: "MultiEdit", tool_input, cwd });
  for (const [file, text] of [
    [RECORDS[0], "x"],
    [RECORDS[1], "x"],
    ["tools/a.mjs", CODE],
    ["tools/a.sh", YES],
    ["tools/a.mjs", "writeVerifyRecord({})"],
    ["CLAUDE.md", "writeVerifyRecord({})"],
  ]) {
    assert.equal(judge(cwd, edit(file, text), "MultiEdit").gate, "art-record-guard", file);
    assert.equal(art(edit(file, text)).gate, "art-record-guard", file);
  }
  for (const [file, text] of [
    ["docs/a.md", CODE],
    ["tools/a.mjs", "x"],
  ]) {
    assert.equal(judge(cwd, edit(file, text), "MultiEdit").block, false, file);
    assert.equal(art(edit(file, text)).block, false, file);
  }
});
