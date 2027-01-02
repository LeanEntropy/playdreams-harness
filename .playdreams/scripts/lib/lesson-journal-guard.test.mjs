// A role's project memory is written by its script: Write, Edit and NotebookEdit of it are denied.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "../../hooks/pretool-dispatch.mjs";
import { journalRefusal } from "./lesson-journal-guard.mjs";

const REL = ".playdreams/var/jen/memory.jsonl";
const write = (file_path) => ({ tool_name: "Write", tool_input: { file_path, content: "{}" } });

test("a role's project memory is written by its script, never by Write or Edit", () => {
  for (const p of [REL, REL.replaceAll("/", "\\"), `${process.cwd()}/${REL}`])
    assert.match(journalRefusal(write(p)), /agent-memory\.mjs/, p);
  assert.match(
    journalRefusal({ tool_name: "NotebookEdit", tool_input: { notebook_path: REL } }),
    /agent-memory\.mjs/,
  );
  const r = dispatch(write(REL));
  assert.equal(r.block, true);
  assert.match(r.message, /agent-memory\.mjs/);
});

test("other files and shell commands pass", () => {
  assert.equal(journalRefusal(write(".playdreams/var/jen/art-log.md")), null);
  const bash = { tool_name: "Bash", tool_input: { command: `cat ${REL}` } };
  assert.equal(journalRefusal(bash), null);
  assert.equal(journalRefusal({}), null);
});
