// An insight a past promotion filed keeps its `promoted` note: the shape is validated and the report
// says where it came from. And the project identity an insight carries.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderReport } from "./insights-lifecycle.mjs";
import { promotedTag, validatePromoted } from "./insights-schema.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { SCOPE_STATE } from "./paths.mjs";
import { clearIdentityCache, resolveProjectIdentity } from "./project-identity.mjs";

test("--report tags a promoted entry with where it came from", () => {
  const row = {
    category: "gotcha",
    observation: "Name the artifact the review is about.",
    fingerprint: "f".repeat(40),
    ts: "2026-09-03T12:00:00.000Z",
    promoted: { lessonId: "L-t1", role: "architect", project: "aurora-drift" },
  };
  const lines = renderReport(JSON.stringify(row), "", { categories: ["gotcha"] }).join("\n");
  assert.match(lines, /\[promoted from aurora-drift\/architect\]/);
  assert.equal(promotedTag({}), "");
});

test("the promoted provenance has a validated shape; the event is a kind + sha1", () => {
  assert.deepEqual(validatePromoted(undefined), {});
  assert.deepEqual(validatePromoted({ lessonId: "L-1", role: "jen", project: "p" }), {
    promoted: { lessonId: "L-1", role: "jen", project: "p" },
  });
  const hash = "a".repeat(40);
  assert.deepEqual(
    validatePromoted({ lessonId: "L-1", role: "jen", project: "p", event: { kind: "gate", hash } })
      .promoted.event,
    { kind: "gate", hash },
  );
  assert.throws(
    () =>
      validatePromoted({
        lessonId: "L-1",
        role: "jen",
        project: "p",
        event: { kind: "feature", hash: "f-12" },
      }),
    /promoted\.event must be/,
  );
  assert.throws(() => validatePromoted({ lessonId: "L-1", role: "jen" }), /promoted.project/);
  assert.throws(() => validatePromoted("nope"), /must be an object/);
});

test("project identity prefers the ledger's name over the directory", () => {
  const root = makeTempDir("pd-identity-");
  clearIdentityCache();
  mkdirSync(join(root, SCOPE_STATE, ".."), { recursive: true });
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ project: { name: "Aurora Drift" } }));
  const { identity, source } = resolveProjectIdentity(root);
  assert.equal(identity, "aurora-drift");
  assert.equal(source, "scope-state");
  const bare = makeTempDir("pd-identity-bare-");
  clearIdentityCache();
  const fallback = resolveProjectIdentity(bare);
  assert.equal(fallback.source, "directory", "no ledger, no git remote -> the directory name");
  assert.ok(fallback.identity.startsWith("pd-identity-bare-"));
});
