// A design persona's engine-MCP access is READ-ONLY, and that is enforced here rather than trusted.
//
// Civi and Jen get the pd-godot-engineering MCP so a design or art dispatch can answer "is this
// feasible in the engine?" without routing every lookup through the orchestrator. They must NOT get
// the mutating half of that server: a persona that can call add_node_to_scene or set_project_setting
// writes engine state it does not own, which is exactly what the single-writer partition exists to
// prevent — and a wildcard on the engine tools would grant precisely that. Since M3.2 the engine
// tools are granted only by their unified names (mcp__playdreams__godot_<tool>).
//
// The failure this guards is a one-character edit: widening the enumerated grant to a wildcard, or
// pasting a write tool into the list while adding a read one. Both read as harmless in review.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readToolInputs, resolveTools } from "./lib/persona-tools.mjs";
import { HARNESS_ROOT } from "./paths.mjs";

const ENGINE_SERVER = "pd-godot-engineering";
const ENGINE_GROUP = "godot";
// The unified engine names, and (should one ever come back) either legacy server spelling.
const onServer = (t) =>
  t.startsWith(`mcp__playdreams__${ENGINE_GROUP}_`) ||
  t.replaceAll("_", "-").includes(ENGINE_SERVER);

// Mutating tools on that server, from its published surface. Anything here is a write.
const WRITE_TOOLS = [
  "add_input_action",
  "add_node_to_scene",
  "connect_signal",
  "create_resource",
  "create_scene",
  "instance_scene",
  "register_autoload",
  "remove_node_from_scene",
  "set_collision_layers",
  "set_node_property",
  "set_project_setting",
];

// The engine-read personas, from their capability grants (.playdreams/personas/capabilities.json):
// every persona holding a grant on the engine group, in any mode.
const INPUTS = readToolInputs({ root: HARNESS_ROOT });
const DESIGN_PERSONAS = Object.entries(INPUTS.capabilities.roles)
  .filter(([, spec]) =>
    spec.grants.some(
      (g) => g.groups?.includes(ENGINE_GROUP) || g.server?.replaceAll("_", "-") === ENGINE_SERVER,
    ),
  )
  .map(([id]) => id);

// The persona's tools: the expansion of its grants — and, when the projected agent was composed
// from this persona (not a track/profile variant), its tools line must equal that expansion.
function toolsLine(persona) {
  const tools = resolveTools({ id: persona, inputs: INPUTS });
  const agent = join(HARNESS_ROOT, ".claude", "agents", `${persona}.md`);
  const src = existsSync(agent) ? readFileSync(agent, "utf8") : "";
  if (src.includes(`GENERATED from .playdreams/personas/${persona}/agent.md `)) {
    const m = src.match(/^tools:\s*(.+)$/m);
    assert.deepEqual(
      m?.[1].split(",").map((t) => t.trim()),
      tools,
      "run projection-build",
    );
  }
  return tools;
}

test("the engine-read personas are civi and jen", () => {
  assert.deepEqual([...DESIGN_PERSONAS].sort(), ["civi", "jen"]);
});

for (const persona of DESIGN_PERSONAS) {
  test(`${persona} gets the engine MCP read-only — no write tool is granted`, () => {
    const granted = toolsLine(persona).filter(onServer);
    assert.ok(granted.length > 0, `${persona} has no ${ENGINE_SERVER} grant at all`);
    for (const write of WRITE_TOOLS) {
      assert.ok(
        !granted.some((g) => g.endsWith(`__${write}`) || g.endsWith(`_${ENGINE_GROUP}_${write}`)),
        `${persona} is granted the WRITE tool ${write} on ${ENGINE_SERVER}`,
      );
    }
  });

  test(`${persona}'s engine grant is enumerated, never a wildcard`, () => {
    for (const g of toolsLine(persona).filter(onServer)) {
      assert.ok(
        !g.includes("*"),
        `${persona} grants ${g} — a wildcard on ${ENGINE_SERVER} includes every mutating tool. ` +
          `Enumerate the read-only tools instead.`,
      );
    }
  });
}

test("the write-tool list is non-empty, so the guard above cannot pass vacuously", () => {
  assert.ok(WRITE_TOOLS.length >= 10);
});
