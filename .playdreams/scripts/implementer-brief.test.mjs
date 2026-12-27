// implementer-brief CLI: for a tool without agent files it prints the whole text of the generated
// agent, on by default, nothing once switched off.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runBrief } from "./implementer-brief.mjs";
import { BRIEF_ENV, briefClose, briefOpen } from "./lib/implementer-brief.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const ON = { [BRIEF_ENV]: "1" };
const inner = (out, kind) => {
  assert.ok(out.startsWith(briefOpen(kind)) && out.trimEnd().endsWith(briefClose(kind)));
  return out.slice(briefOpen(kind).length, out.lastIndexOf(briefClose(kind))).trim();
};
const agentText = (name) =>
  readFileSync(join(HARNESS_ROOT, `.claude/agents/${name}.md`), "utf8")
    .replace(/\r\n/g, "\n")
    .replace(/^---[\s\S]*?\n---\n<!--.*-->\n/, "")
    .trim();

test("switched off (env 0): nothing on stdout, a pass verdict that says the brief is off", () => {
  const r = runBrief([], { env: { [BRIEF_ENV]: "0" } });
  assert.equal(EXIT[r.verdict.status], 0);
  assert.equal(r.out, "");
  assert.match(r.verdict.detail, /off/);
});

test("default on: prints exactly the rules of the generated agent, per kind", () => {
  const impl = runBrief([], { env: {} });
  assert.equal(impl.verdict.status, "pass");
  assert.equal(inner(impl.out, "implementer"), agentText("pd-implementer"));
  const rev = runBrief(["--kind", "reviewer"], { env: ON });
  assert.equal(inner(rev.out, "reviewer"), agentText("pd-reviewer"));
  assert.doesNotMatch(rev.out, /Godot standards digest/);
});

test("an unknown kind is unverifiable (exit 2), nothing printed", () => {
  const r = runBrief(["--kind", "architect"], { env: ON });
  assert.equal(EXIT[r.verdict.status], 2);
  assert.equal(r.out, "");
});
