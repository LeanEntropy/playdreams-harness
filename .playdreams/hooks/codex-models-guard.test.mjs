// codex-models-guard (security review 4): the Codex reviewer selection file — accepted model, cost
// ceiling, owner attestations — is written only by the wrapper's Node commands, never by an agent's
// Write/Edit/NotebookEdit or shell write. Reads stay allowed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mentionsCodex } from "./codex-exec-guard.mjs";
import { decide } from "./codex-models-guard.mjs";

const F = ".playdreams/var/state/codex-models.json";
const sh = (tool, command) => decide({ tool_name: tool, tool_input: { command } }).block;

test("a Write, Edit or NotebookEdit of the selection file is denied, in any path spelling", () => {
  for (const tool of ["Write", "Edit"])
    for (const p of [F, `C:\\repo\\${F.replaceAll("/", "\\")}`, `/home/u/repo/${F}`])
      assert.equal(decide({ tool_name: tool, tool_input: { file_path: p } }).block, true, p);
  assert.equal(decide({ tool_name: "NotebookEdit", tool_input: { notebook_path: F } }).block, true);
  assert.match(decide({ tool_name: "Write", tool_input: { file_path: F } }).reason, /OWNER-RUN/);
});

test("other files, including look-alikes, are not this guard's business", () => {
  for (const p of [".playdreams/var/state/codex-models.json.bak", "docs/codex-models.md", "x.json"])
    assert.equal(decide({ tool_name: "Write", tool_input: { file_path: p } }).block, false, p);
});

test("shell writes of the selection file are denied", () => {
  const writes = [
    `echo '{"costCeiling":"high"}' > ${F}`,
    `cp /tmp/x.json ${F}`,
    `sed -i 's/standard/high/' ${F}`,
    `git checkout -- ${F}`,
    `node -e "require('fs').writeFileSync('.playdreams/var/state/codex'+'-models.json','{}')"`,
    `python -c "open('${F}','w')"`,
  ];
  for (const c of writes) assert.equal(sh("Bash", c), true, c);
  for (const c of [
    `Set-Content ${F} '{}' -Encoding utf8`,
    `'{}' | Out-File ${F} -Encoding utf8`,
    `Copy-Item x.json ${F}`,
  ])
    assert.equal(sh("PowerShell", c), true, c);
});

test("reads and the wrapper's own commands stay allowed", () => {
  for (const c of [
    `cat ${F}`,
    `jq .accepted ${F}`,
    `git diff -- ${F}`,
    "node .playdreams/scripts/codex-review.mjs models accept reviewer-strong m",
    "node --test .playdreams/scripts/lib/codex-models.test.mjs",
  ])
    assert.equal(sh("Bash", c), false, c);
  assert.equal(sh("PowerShell", `Get-Content ${F}`), false);
});

test("second review 1: redirect spellings, escapes and globs are writes", () => {
  const writes = [
    `echo x >${F}`,
    `echo x 1>${F}`,
    `echo x >|${F}`,
    `echo x &>${F}`,
    `echo x >>${F}`,
    `echo x>${F}`,
    `echo x > "${F}"`,
    "echo x > .playdreams/var/state/co\\dex-models.json",
    "echo x > .playdreams/var/state/'codex'-models.json",
    "cp x .playdreams/var/state/codex-models.js?n",
    "cp x .playdreams/var/state/codex-models*",
    "cp x .playdreams/var/state/codex-models.[j]son",
  ];
  for (const c of writes) assert.equal(sh("Bash", c), true, c);
  assert.equal(sh("PowerShell", "'{}' > .playdreams\\var\\state\\codex-models.json"), true);
  assert.equal(sh("Bash", `cat ${F} | jq .accepted`), false, "a pipe after a read is still a read");
});

test("second review 2: Write/Edit paths are compared after OS normalisation", () => {
  const w = (file_path, platform, cwd = "C:\\repo") =>
    decide({ tool_name: "Write", cwd, tool_input: { file_path } }, { platform }).block;
  assert.equal(w(".playdreams/var/state/codex-models.json.", "win32"), true, "trailing dot");
  assert.equal(w(".playdreams/var/state/codex-models.json  ", "win32"), true, "trailing spaces");
  assert.equal(w(".playdreams/var/state./codex-models.json", "win32"), true, "dotted component");
  assert.equal(w(".PLAYDREAMS\\Var\\STATE\\Codex-Models.JSON", "win32"), true, "case");
  assert.equal(w(".playdreams/var/x/../state/codex-models.json", "win32"), true, "dot-dot");
  assert.equal(w("C:\\repo\\.playdreams\\var\\state\\codex-models.json", "win32"), true);
  assert.equal(w("./.playdreams/var/state/codex-models.json", "linux", "/repo"), true);
  assert.equal(w(".playdreams/var/state/codex-models.json.bak", "win32"), false);
  assert.equal(
    w(".playdreams/var/state/codex-models.json.", "linux", "/repo"),
    false,
    "posix keeps dots",
  );
});

test("the codex mention pre-check is never stricter than the shell (security review 1)", () => {
  for (const c of ['c"o"dex', "c'o'dex", "co\\dex", "co`dex", "co^dex", "CODEX"])
    assert.equal(mentionsCodex(c), true, c);
  assert.equal(mentionsCodex("git status"), false);
});
