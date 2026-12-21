// implementer-brief CLI: the Codex parity path prints the same brief the SubagentStart hook injects,
// on by default (plan 4.6), nothing once switched off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runBrief } from "./implementer-brief.mjs";
import { BRIEF_ENV, briefOpen, buildBrief } from "./lib/implementer-brief.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const ON = { [BRIEF_ENV]: "1" };

test("switched off (env 0): nothing on stdout, a pass verdict that says the brief is off", () => {
  const r = runBrief([], { env: { [BRIEF_ENV]: "0" } });
  assert.equal(EXIT[r.verdict.status], 0);
  assert.equal(r.out, "");
  assert.match(r.verdict.detail, /off/);
});

test("default on: prints exactly the brief the hook builds, per kind", () => {
  const impl = runBrief([], { env: {} });
  assert.equal(impl.verdict.status, "pass");
  assert.equal(impl.out, `${buildBrief("implementer", { root: HARNESS_ROOT })}\n`);
  assert.ok(impl.out.startsWith(briefOpen("implementer")));
  const rev = runBrief(["--kind", "reviewer"], { env: ON });
  assert.ok(rev.out.startsWith(briefOpen("reviewer")));
  assert.doesNotMatch(rev.out, /Godot standards digest/);
});

test("an unknown kind is unverifiable (exit 2), nothing printed", () => {
  const r = runBrief(["--kind", "architect"], { env: ON });
  assert.equal(EXIT[r.verdict.status], 2);
  assert.equal(r.out, "");
});
