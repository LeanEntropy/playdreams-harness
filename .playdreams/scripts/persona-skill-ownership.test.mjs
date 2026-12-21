// @policy-test
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { personaIds } from "./lib/roles.mjs";

// SKILL OWNERSHIP (capabilities.json `skills`). Claude Code lists every project skill to every agent
// and offers no per-subagent listing scope, so ownership is carried by the owner's context naming
// each skill it owns. This pins: every skill has exactly one owner; the map names no ghost skill;
// each owner's context names each of its skills; and no skill is hidden from model invocation.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OWNERS = ["civi", "jen", "dani", "engineering", "shared"];
const map = JSON.parse(
  readFileSync(join(ROOT, ".playdreams/personas/capabilities.json"), "utf8"),
).skills;

function skillDirs() {
  const parents = [".playdreams/skills"];
  const engines = join(ROOT, ".playdreams/engines");
  for (const e of readdirSync(engines)) parents.push(`.playdreams/engines/${e}/skills`);
  const out = new Map();
  for (const rel of parents) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    for (const name of readdirSync(abs))
      if (existsSync(join(abs, name, "SKILL.md"))) out.set(name, `${rel}/${name}/SKILL.md`);
  }
  return out;
}

const skills = skillDirs();
const owned = Object.entries(map.owners).flatMap(([o, list]) => list.map((s) => [s, o]));

test("the owner set is fixed and every persona owns skills", () => {
  assert.deepEqual(Object.keys(map.owners).sort(), [...OWNERS].sort());
  for (const id of personaIds()) assert.ok(map.owners[id]?.length, `${id} owns no skills`);
  assert.deepEqual(
    Object.keys(map.namedIn).sort(),
    OWNERS.filter((o) => o !== "shared").sort(),
    "namedIn covers every owner but shared",
  );
});

test("every project skill has exactly one owner and the map names no ghost skill", () => {
  const seen = new Map();
  for (const [s, o] of owned) {
    assert.ok(!seen.has(s), `${s} owned twice (${seen.get(s)}, ${o})`);
    seen.set(s, o);
  }
  const unowned = [...skills.keys()].filter((s) => !seen.has(s));
  // An `optional` skill comes from an add-on kit a harness may not carry: absent is not a ghost.
  const optional = new Set(map.optional ?? []);
  for (const s of optional) assert.ok(seen.has(s), `optional skill ${s} has no owner`);
  const ghosts = [...seen.keys()].filter((s) => !skills.has(s) && !optional.has(s));
  assert.deepEqual(unowned, [], "skills without an owner in capabilities.json skills.owners");
  assert.deepEqual(ghosts, [], "owners name skills that do not exist");
});

test("each owner's context names every skill it owns", () => {
  for (const [owner, rel] of Object.entries(map.namedIn)) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    const missing = map.owners[owner].filter((s) => !text.includes(`\`${s}\``));
    assert.deepEqual(missing, [], `${rel} must name ${owner}'s skills (backticked)`);
  }
});

test("no project skill is hidden from model invocation", () => {
  for (const [name, rel] of skills) {
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(join(ROOT, rel), "utf8"))?.[1] ?? "";
    assert.ok(
      !/^disable-model-invocation:\s*true/m.test(fm),
      `${name} hides itself from the model`,
    );
  }
});
