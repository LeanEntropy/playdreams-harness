// --resolve on a customized persona (Task 3.7): the resolver leaves either a role-layer file that
// composes or the untouched legacy file, never one that fails to compose.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { holdBrokenPersonas } from "./persona-resolve-guard.mjs";

const REL = ".playdreams/personas/civi/agent.md";
const ROLE = nodeFs.readFileSync(`${HARNESS_ROOT}/${REL}`, "utf8");
const LEGACY = "---\nname: civi\ndescription: d\ntools: Read\nrole: game-designer\n---\n\n# Civi\n";
// A 3-way merge that kept the legacy tools: line inside a role-layer frontmatter.
const HYBRID = ROLE.replace("layer: role", "layer: role\ntools: Read");
const row = (over) => ({ file: REL, sidecar: `${REL}.harness-new`, auto: true, ...over });
const opts = { fsLike: nodeFs, root: HARNESS_ROOT };
const plan = (rows, sidecarText) => holdBrokenPersonas(rows, () => sidecarText, opts);

test("adopting a role-layer sidecar that composes stays automatic", () => {
  const [e] = plan([row({ verdict: "ADOPT" })], ROLE);
  assert.equal(e.verdict, "ADOPT");
  assert.equal(e.auto, true);
});

test("a clean merge to a legacy file that still projects stays automatic", () => {
  const [e] = plan([row({ verdict: "MERGED", merged: LEGACY })], null);
  assert.equal(e.auto, true);
});

test("a merge that would not compose goes back to the residue, naming why", () => {
  const [e] = plan([row({ verdict: "MERGED", merged: HYBRID })], null);
  assert.equal(e.verdict, "MERGE");
  assert.equal(e.auto, false);
  assert.match(e.evidence, /would not project .*frontmatter key "tools"/);
});

test("the proposed overlay is composed with the proposed role text before either is written", () => {
  const [ok] = plan([row({ verdict: "ADOPT", overlay: "## Decisions\n- mine\n" })], ROLE);
  assert.equal(ok.auto, true);
  const [bad] = plan([row({ verdict: "OVERLAY", overlay: "- {{> memory}}\n" })], ROLE);
  assert.equal(bad.verdict, "MERGE");
  assert.equal(bad.auto, false);
  assert.match(bad.evidence, /would not project .*var\/civi\/persona\.md/);
});

test("non-persona rows and manual rows are untouched", () => {
  const other = { file: "x.mjs", sidecar: "x.mjs.harness-new", auto: true, verdict: "ADOPT" };
  const manual = row({ verdict: "MERGE", auto: false, evidence: "conflict" });
  assert.deepEqual(plan([{ ...other }, { ...manual }], "junk"), [other, manual]);
});
