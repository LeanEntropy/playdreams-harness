// @policy-test
// pd_guide (plan Phase 4): a deterministic, read-only table lookup — task -> tools, skills, order.
// No model picks anything: every name in the table is a real tool or skill, checked here.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { GUIDE_TABLE, guideLookup, pdTools } from "./pd-tools.mjs";
import { groupOf } from "./tool-registry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLAYDREAMS = join(HERE, "..", "..");
const catalogue = JSON.parse(readFileSync(join(HERE, "pinned-catalogue.json"), "utf8")).tools;
const LOCAL = new Set(["pd", "chat", "studio", "art", "civcharts"]);

function skillExists(name) {
  if (existsSync(join(PLAYDREAMS, "skills", name, "SKILL.md"))) return true;
  return readdirSync(join(PLAYDREAMS, "engines")).some((e) =>
    existsSync(join(PLAYDREAMS, "engines", e, "skills", name, "SKILL.md")),
  );
}

test("the table is well formed: unique tasks, ordered steps, each step a tool or a skill", () => {
  const ids = GUIDE_TABLE.tasks.map((t) => t.task);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length >= 5);
  for (const t of GUIDE_TABLE.tasks) {
    assert.ok(t.summary && Array.isArray(t.steps) && t.steps.length, t.task);
    for (const s of t.steps) assert.equal(Number(Boolean(s.tool)) + Number(Boolean(s.skill)), 1);
  }
});

test("every tool the table names exists (catalogue or a local group); every skill exists", async () => {
  const { ACTIONS } = await import("./action-registry.mjs");
  const local = new Set([
    "pd_status",
    "pd_guide",
    "chat_read",
    "chat_reply",
    "chat_ask",
    ...ACTIONS.map((a) => a.name),
  ]);
  const hosted = new Set(catalogue.map((t) => t.name));
  for (const t of GUIDE_TABLE.tasks)
    for (const s of t.steps) {
      if (s.tool)
        assert.ok(
          LOCAL.has(groupOf(s.tool)) ? local.has(s.tool) : hosted.has(s.tool),
          `${t.task}: ${s.tool}`,
        );
      else assert.ok(skillExists(s.skill), `${t.task}: skill ${s.skill}`);
    }
});

test("a known task returns its ordered steps, availability per this project's config", () => {
  const web = guideLookup("write-gdscript", { engine: "web" });
  assert.equal(web.task, "write-gdscript");
  const steps = web.steps.filter((s) => s.tool);
  assert.ok(steps.length > 0);
  assert.ok(
    steps.every((s) => s.available === false),
    "no godot_* tools on a web project",
  );
  const godot = guideLookup("write-gdscript", { engine: "godot" });
  assert.ok(godot.steps.filter((s) => s.tool).every((s) => s.available === true));
});

test("an unknown task lists every task; lookups are deterministic", () => {
  const r = guideLookup("make it fun", {});
  assert.equal(r.found, false);
  assert.deepEqual(
    r.tasks.map((t) => t.task),
    GUIDE_TABLE.tasks.map((t) => t.task),
  );
  assert.deepEqual(guideLookup("find-art-assets", {}), guideLookup("find-art-assets", {}));
});

test("pd_guide is registered read-only in group pd", async () => {
  const tool = pdTools({ getConfig: () => ({ engine: "godot" }) }).find(
    (t) => t.name === "pd_guide",
  );
  assert.ok(tool);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.required, ["task"]);
  const out = await tool.handler({ task: "find-art-assets" });
  assert.equal(out.task, "find-art-assets");
});
