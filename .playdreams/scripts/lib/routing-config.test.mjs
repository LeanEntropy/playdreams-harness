// The `routing` setting: what it accepts, and what the router, its command line and the generated
// CLAUDE.md table do with it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderRoutingTable, syncClaudeMdFile } from "../claude-md-blocks.mjs";
import { canReview, modelFor, resolveReview, TIERS, tiersFor } from "../model-router.mjs";
import { checkRouting, readRouting } from "./routing-config.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), "..");
const TASKS = Object.keys(TIERS);

function project(settings) {
  const root = makeTempDir("routing-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(
    join(root, ".playdreams/config.json"),
    typeof settings === "string" ? settings : JSON.stringify(settings),
  );
  return root;
}

test("a valid section is read; an unknown extra key and a note are ignored", () => {
  const section = { implement: "fable", research: "my-model-2.1", note: "why", codex: { a: 1 } };
  assert.deepEqual(checkRouting(section, TASKS), {
    routing: { implement: "fable", research: "my-model-2.1" },
    problems: [],
  });
});

test("damage gives a warning and the shipped models", () => {
  for (const settings of ["{ broken", { routing: "fable" }, { routing: ["fable"] }]) {
    const r = readRouting(TASKS, { root: project(settings) });
    assert.deepEqual(r.routing, {});
    assert.equal(r.problems.length, 1, JSON.stringify(settings));
  }
  for (const bad of [3, "", "two words", "$(x)", "a|b", "`x`", null]) {
    const r = checkRouting({ implement: bad, plan: "fable" }, TASKS);
    assert.deepEqual(r.routing, { plan: "fable" }, JSON.stringify(bad));
    assert.equal(r.problems.length, 1);
  }
  assert.match(checkRouting({ implment: "fable" }, TASKS).problems[0], /unknown task type/);
  assert.deepEqual(readRouting(TASKS, { root: makeTempDir("routing-none-") }).problems, []);
});

test("modelFor uses the setting over the shipped table", () => {
  const routing = { implement: "fable", research: "my-model" };
  assert.equal(modelFor("implement", { routing }), "fable");
  assert.equal(modelFor("research", { routing }), "my-model");
  assert.equal(modelFor("plan", { routing }), "opus");
  assert.equal(
    modelFor("validation", { routing: { validation: "sonnet" }, escalate: true }),
    "opus",
  );
});

test("the floor for known models does not change, whatever the setting says", () => {
  const routing = { review: "haiku", implement: "claude-opus-5-6" };
  assert.equal(modelFor("review", { routing }), "opus");
  assert.equal(modelFor("review", { routing, authoredBy: "opus" }), "opus");
  // A full id the setting names ranks as its family.
  assert.equal(canReview("sonnet", "claude-opus-5-6", routing), false);
  assert.equal(modelFor("review", { routing, authoredBy: "claude-opus-5-6" }), "opus");
  assert.equal(resolveReview({ routing, authoredBy: "opus" }).rankChecked, true);
});

test("a review by or of a named unranked model goes ahead and is not a passed check", () => {
  const by = resolveReview({ routing: { review: "my-model" }, authoredBy: "opus" });
  assert.equal(by.model, "my-model");
  assert.equal(by.rankChecked, false);
  assert.match(by.reason, /^rank not checked/);
  const of = resolveReview({ routing: { implement: "my-model" }, authoredBy: "my-model" });
  assert.equal(of.model, "opus");
  assert.equal(of.rankChecked, false);
});

test("a name the setting does not use is still refused", () => {
  const routing = { implement: "my-model" };
  for (const bad of ["other-model", "my-model-2", "__proto__", ["opus"]]) {
    assert.throws(() => modelFor("review", { routing, authoredBy: bad }), /unknown model tier/);
    assert.throws(() => modelFor("review", { routing, prefer: bad }), /unknown model tier/);
    assert.throws(() => canReview(bad, "opus", routing), /unknown model tier/);
  }
  assert.throws(() => modelFor("review", { authoredBy: "my-model" }), /unknown model tier/);
});

test("the command line reads the project's setting, warns, and still fails on unknown names", () => {
  const root = project({ routing: { implement: "my-model", review: "my-model", implment: "x" } });
  cpSync(SCRIPTS, join(root, ".playdreams/scripts"), {
    recursive: true,
    filter: (p) => !/(node_modules|fixtures__|\.test\.mjs)$/.test(p),
  });
  const cli = (...args) =>
    spawnSync(process.execPath, [join(root, ".playdreams/scripts/model-router.mjs"), ...args], {
      encoding: "utf8",
      windowsHide: true,
    });
  const implement = cli("implement");
  assert.equal(implement.stdout.trim(), "my-model", implement.stderr);
  assert.match(implement.stderr, /unknown task type "implment"/);
  const review = cli("review", "--authoredBy", "opus");
  assert.equal(review.status, 0);
  assert.equal(review.stdout.trim(), "my-model");
  assert.match(review.stderr, /rank not checked/);
  assert.equal(cli("implment").status, 1, "a task name is never invented");
  assert.equal(cli("review", "--authoredBy", "other").status, 1);
});

test("the CLAUDE.md table prints every model in use, with the project's setting", () => {
  const table = renderRoutingTable({ ...TIERS, implement: "fable", research: "my-model" });
  assert.match(table, /^\| `implement` \| \*\*fable\*\* \|$/m);
  assert.match(table, /^\| `research` \| \*\*my-model\*\* \(rank not checked\) \|$/m);
  assert.match(table, /^\| .*`plan`.* \| \*\*opus\*\* \|$/m);

  const root = project({ routing: { implement: "fable" } });
  assert.equal(tiersFor(root).implement, "fable");
  writeFileSync(
    join(root, "CLAUDE.md"),
    "<!-- GENERATED:model-routing -->\n<!-- /GENERATED:model-routing -->\n",
  );
  assert.equal(syncClaudeMdFile(root, { write: true }).changed, true);
  assert.equal(syncClaudeMdFile(root, { write: false }).changed, false);
  writeFileSync(join(root, ".playdreams/config.json"), "{}");
  assert.equal(
    syncClaudeMdFile(root, { write: false }).changed,
    true,
    "a settings change is drift",
  );
});
