// Insights A13: a team-dispatched Jen could not record her verdict — her runtime agent_type was a
// teammate name (`jen-ui`), not exactly a track, so the writer resolved to [none] from
// runtime-nonpersona. A runtime identity whose name is a track plus a member suffix, or a
// namespace-qualified track, maps onto that track; anything else stays non-persona.
import assert from "node:assert/strict";
import { test } from "node:test";
import { jenIdentity } from "../hooks/art-record-guard.mjs";
import { resolveWriters, trackForAgent } from "./ownership.mjs";

test("trackForAgent maps a team member's name or a qualified definition onto its track", () => {
  for (const [agent, track] of [
    ["jen", "jen"],
    ["Jen-UI", "jen"],
    ["jen-1", "jen"],
    ["jen_art", "jen"],
    ["playdreams:jen", "jen"],
    ["civi-gdd", "civi"],
    ["dani@team", "dani"],
    ["dev-impl-2", "dev"],
  ])
    assert.equal(trackForAgent(agent), track, agent);
  for (const agent of ["general-purpose", "jenny", "jen-civi", "orchestrator", "", "x:jen:y"])
    assert.equal(trackForAgent(agent), null, agent);
});

test("a team-dispatched Jen resolves to the jen track and may record the verdict", () => {
  const p = { agent_type: "jen-ui", tool_name: "Bash", tool_input: { command: "echo" } };
  assert.deepEqual(resolveWriters(p, { root: "/nonexistent" }), {
    tracks: ["jen"],
    source: "runtime",
  });
  assert.equal(jenIdentity(p, { root: "/nonexistent" }).ok, true);
  assert.equal(jenIdentity({ ...p, agent_type: "general-purpose" }).ok, false);
});
