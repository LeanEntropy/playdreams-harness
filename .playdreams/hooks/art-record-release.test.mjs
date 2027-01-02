// @policy-test
// The release record (release-verify.json) holds the release checks and the user's one-time yes for a
// build whose pack is too new to read. Only the release tools write it. Commands are judged, never run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { makePck } from "../scripts/lib/windows-build-testkit.mjs";
import { run } from "../scripts/newer-pack-allow.mjs";
import {
  readRecords,
  recordPlaceholderGate,
  sha256File,
} from "../scripts/release-verify-record.mjs";

const cwd = guardProject();
const RV = ".playdreams/var/state/release-verify.json";
const ALLOW =
  'node .playdreams/scripts/newer-pack-allow.mjs record-unverified --artifact g.pck --reason "ok"';
const gate = (command, tool) => judge(cwd, command, tool).gate;

const WRITES = [
  `echo '{}' > ${RV}`,
  `echo '{}' | tee ${RV}`,
  `sed -i 's/a/b/' ${RV}`,
  `cp /tmp/r.json ${RV}`,
  `mv /tmp/r.json ${RV}`,
  `rm ${RV}`,
  `rm ${RV}; ls`,
  `git checkout -- ${RV}`,
  `git restore ${RV}`,
  `git show HEAD~1:${RV} > ${RV}`,
  `cat > ${RV} <<'EOF'\n[]\nEOF`,
  `cd .playdreams/var/state && echo '[]' > release-verify.json`,
  `node -e "require('fs').writeFileSync('${RV}','[]')"`,
  `node -e "require('fs').writeFileSync('.playdreams/var/state/release-verify'+'.json','[]')"`,
  `python -c "open('${RV}','w').write('[]')"`,
  `node -e "import('./.playdreams/scripts/release-verify-writer.mjs').then(m=>m.appendMerged('h',{unreadPack:{}}))"`,
  `node --input-type=module -e "import {recordOverride} from './.playdreams/scripts/release-verify-record.mjs'; recordOverride({})"`,
];
const PS_WRITES = [
  `'[]' | Set-Content ${RV}`,
  `Remove-Item ${RV}`,
  `Copy-Item C:/tmp/r.json ${RV}`,
  `[IO.File]::WriteAllText('${RV}','[]')`,
];

test("no command writes the release record", () => {
  for (const c of WRITES) assert.ok(gate(c), c);
  for (const c of PS_WRITES) assert.ok(gate(c, "PowerShell"), c);
});

test("nor does a file tool", () => {
  const file_path = join(cwd, RV);
  for (const [tool, input] of [
    ["Write", { file_path, content: "[]" }],
    ["Edit", { file_path, old_string: "a", new_string: "b" }],
    ["Write", { file_path: `${file_path}.tmp`, content: "[]" }],
  ])
    assert.equal(judge(cwd, input, tool).gate, "art-record-guard", tool);
});

test("no saved script holds the permission command or the record's writer", () => {
  const save = (name, content) =>
    judge(cwd, { file_path: join(cwd, name), content }, "Write").gate ?? null;
  for (const [name, content] of [
    ["tools/allow.sh", ALLOW],
    ["tools/allow", ALLOW],
    ["package.json", JSON.stringify({ scripts: { ok: ALLOW } })],
    [
      "tools/a.mjs",
      "import { recordUnverifiedPack } from '../.playdreams/scripts/newer-pack-allow.mjs';",
    ],
    [
      "tools/b.mjs",
      "import { appendMerged } from '../.playdreams/scripts/release-verify-writer.mjs';",
    ],
  ])
    assert.equal(save(name, content), "art-record-guard", name);
  const edit = { file_path: join(cwd, "tools/a.sh"), old_string: "x", new_string: ALLOW };
  assert.equal(judge(cwd, edit, "Edit").gate, "art-record-guard");
  assert.equal(
    save("docs/release.md", `The user types: ! ${ALLOW}`),
    null,
    "a document explains it",
  );
});

test("reading the record, the release tools and their tests stay allowed", () => {
  for (const c of [
    `cat ${RV}`,
    `jq '.[-1]' ${RV}`,
    `git diff ${RV}`,
    `git log --oneline -- ${RV}`,
    `grep -c artifactHash ${RV}`,
    "grep -rn record-unverified .playdreams/scripts",
    "node .playdreams/scripts/export-windows.mjs --project Game",
    "node .playdreams/scripts/export-windows.mjs --release --project Game",
    "node .playdreams/scripts/export-android.mjs --release",
    "node .playdreams/scripts/store-deploy.mjs plan --store play",
    "node --test .playdreams/scripts/release-verify-record.test.mjs",
    "node --test .playdreams/scripts/newer-pack-allow.test.mjs",
    'git commit -m "fix(release): keep release-verify.json entries" -- docs/a.md',
  ])
    assert.equal(judge(cwd, c).block, false, `${c}: ${judge(cwd, c).message}`);
});

test("the tools themselves still save: an export's check, and the yes the user types with !", () => {
  const root = guardProject();
  const file = join(root, "g.pck");
  writeFileSync(file, makePck({ ".godot/imported/s.png-a.ctex": "art" }, 5));
  const artifactHash = sha256File(file);
  recordPlaceholderGate({ artifactHash, ok: false, binding: "unreadable" }, { root });
  assert.equal(readRecords(root).at(-1).placeholderGate.binding, "unreadable");
  assert.equal(gate(ALLOW), "self-unlock-guard", "the agent may not run it");
  const argv = ["record-unverified", "--artifact", file, "--reason", "played it"];
  assert.equal(run(argv, root).status, "pass");
  assert.equal(readRecords(root).at(-1).unreadPack.reason, "played it");
});
