// The actor resolver: who is doing this tool call — a persona subagent, an implementer, the main
// session, or the main session with an adopted persona.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ACTIVE_TRACK } from "../paths.mjs";
import { resolveActor } from "./actor.mjs";
import { personaIds } from "./roles.mjs";
import { makeTempDir } from "./test-tmp.mjs";

test("a persona subagent resolves to that persona", () => {
  for (const t of [...personaIds(), "Jen"])
    assert.deepEqual(resolveActor({ agent_id: "a1", agent_type: t }, { track: "orchestrator" }), {
      actor: t.toLowerCase(),
      source: "subagent",
    });
});

test("any other subagent (implementer, generic, GDS, dev) resolves to impl", () => {
  for (const t of ["general-purpose", "claude", "dev", "gds-investigate", "Explore"])
    assert.equal(resolveActor({ agent_id: "a1", agent_type: t }, { track: "civi" }).actor, "impl");
  assert.equal(resolveActor({ agent_id: "a1" }, { track: "civi" }).actor, "impl");
});

test("no agent fields resolves to main; an adopted persona replaces main", () => {
  assert.deepEqual(resolveActor({}, { track: "orchestrator" }), { actor: "main", source: "main" });
  assert.deepEqual(resolveActor({}, { track: "civi" }), { actor: "civi", source: "adopted" });
  assert.equal(resolveActor(null, { track: "dev" }).actor, "main");
});

test("the adopted persona is read from ACTIVE_TRACK under the root", () => {
  const root = makeTempDir("actor-");
  try {
    assert.equal(resolveActor({}, { root }).actor, "main");
    mkdirSync(join(root, ACTIVE_TRACK, ".."), { recursive: true });
    writeFileSync(join(root, ACTIVE_TRACK), JSON.stringify({ track: "civi" }));
    assert.deepEqual(resolveActor({}, { root }), { actor: "civi", source: "adopted" });
    writeFileSync(join(root, ACTIVE_TRACK), "{not json");
    assert.equal(resolveActor({}, { root }).actor, "main");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
