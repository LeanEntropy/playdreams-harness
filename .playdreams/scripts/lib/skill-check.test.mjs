import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDraftText } from "./skill-check.mjs";

const OK =
  "---\nname: local-hex-grid\ndescription: Use when laying out a hex grid board.\n---\n# Hex grid\nSteps.\n";
test("a valid draft has no errors", () => {
  assert.deepEqual(checkDraftText(OK, { name: "local-hex-grid" }), []);
});
test("text before the frontmatter is refused", () => {
  assert.match(checkDraftText(`note\n${OK}`, { name: "local-hex-grid" }).join(";"), /line 1/);
});
test("a name that is not the directory is refused", () => {
  assert.match(checkDraftText(OK, { name: "local-other" }).join(";"), /does not match/);
});
test("a description with no trigger clause is refused", () => {
  const t = OK.replace("Use when laying out", "Hex grids for");
  assert.match(checkDraftText(t, { name: "local-hex-grid" }).join(";"), /trigger/);
});
test("an over-long name, an over-long description and an empty body are refused", () => {
  const long = "a".repeat(65);
  assert.ok(checkDraftText(OK.replaceAll("local-hex-grid", long), { name: long }).length > 0);
  const d = OK.replace("board.", `board ${"x".repeat(1100)}`);
  assert.match(checkDraftText(d, { name: "local-hex-grid" }).join(";"), /1024/);
  const empty = "---\nname: local-hex-grid\ndescription: Use when x.\n---\n";
  assert.match(checkDraftText(empty, { name: "local-hex-grid" }).join(";"), /body/);
});
