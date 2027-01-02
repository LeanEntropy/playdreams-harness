// PERSONA COMMAND SEEDS FROM THE REGISTRY (agent base/role-layer plan Task 4.2): install-into's
// SEED_IF_ABSENT carries .playdreams/commands/<id>.md for every registered persona, so a role added to
// roles.json gets its command seeded with no installer edit. The registry override is set BEFORE
// install-into is first imported (it derives the seed list at import time).
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { test } from "node:test";
import { ROLES_FILE, setRolesOverride } from "./lib/roles.mjs";

const PERSONA_COMMANDS = [
  ".playdreams/commands/civi.md",
  ".playdreams/commands/jen.md",
  ".playdreams/commands/dani.md",
];

function withDeploy() {
  const doc = JSON.parse(nodeFs.readFileSync(ROLES_FILE, "utf8"));
  doc.roles.deploy = { ...structuredClone(doc.roles.dani), displayName: "Deploy" };
  doc.tracks.splice(3, 0, "deploy");
  return doc;
}

test("the shipped registry seeds exactly the three persona commands", async () => {
  const { personaCommandSeeds } = await import("./lib/roles-derive.mjs");
  assert.deepEqual([...personaCommandSeeds()].sort(), [...PERSONA_COMMANDS].sort());
});

test("a registry with a fourth persona seeds its command too", async () => {
  setRolesOverride(withDeploy());
  const { SEED_IF_ABSENT } = await import("./install-into.mjs");
  for (const rel of [...PERSONA_COMMANDS, ".playdreams/commands/deploy.md"])
    assert.ok(SEED_IF_ABSENT.has(rel), `${rel} is seeded`);
});
