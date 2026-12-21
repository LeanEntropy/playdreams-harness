// A REGISTERED ROLE IS ENOUGH (plan Tasks 2.3-2.5): with a fixture registry carrying an extra persona
// `deploy`, the derived modules pick it up with no code edit. The override is set BEFORE the modules
// under test are first imported (they derive their lists at import time), so they are imported
// dynamically, after it.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { test } from "node:test";
import { ROLES_FILE, setRolesOverride } from "./roles.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export function deployRegistry() {
  const doc = JSON.parse(nodeFs.readFileSync(ROLES_FILE, "utf8"));
  const civi = structuredClone(doc.roles.civi);
  doc.roles.deploy = {
    ...civi,
    displayName: "Deploy",
    title: "Release Engineer",
    description: "Release engineer.",
    modelRole: "release-engineer",
    domain: { id: "deploy", what: "release builds", strong: ["release build"], weak: [] },
    ownerText: "Deploy (release builds)",
    varDir: ".playdreams/var/deploy",
    log: { path: ".playdreams/var/deploy/deploy-log.md", title: "# Deploy Log" },
    deliverables: {},
  };
  doc.tracks.splice(3, 0, "deploy");
  doc.pathRules.unshift({ owner: "deploy", prefix: "fastlane/release/" });
  return doc;
}

setRolesOverride(deployRegistry());

test("resolveActor returns a registered persona for its plain, team and namespaced names", async () => {
  const { resolveActor, PERSONAS } = await import("./actor.mjs");
  assert.ok(PERSONAS.includes("deploy"));
  for (const name of ["deploy", "deploy-ui", "playdreams:deploy"])
    assert.deepEqual(resolveActor({ agent_type: name }), { actor: "deploy", source: "subagent" });
  assert.equal(resolveActor({ agent_type: "deploy-jen" }).actor, "impl", "two roles is nobody");
  assert.equal(resolveActor({}, { track: "deploy" }).actor, "deploy");
});

test("the memory replay gate requires a registered persona's block", async () => {
  const { decide, replayAgentFor } = await import("../../hooks/memory-replay-gate.mjs");
  const { BLOCK_CLOSE, BLOCK_OPEN } = await import("../memory-replay.mjs");
  assert.equal(replayAgentFor({ subagent_type: "deploy" }), "deploy");
  const root = makeTempDir("roles-fixture-gate-");
  const task = (prompt) => ({ tool_name: "Task", tool_input: { subagent_type: "deploy", prompt } });
  // The dispatch input is never rewritten (cd7ca6a3); the block reaches the subagent at SubagentStart.
  assert.deepEqual(decide(task("ship it"), { root }), { block: false });
  const { onSubagentStart, recordPending } = await import("../../hooks/memory-replay-start.mjs");
  recordPending({ ...task("ship it"), session_id: "s-deploy" }, { root });
  const start = onSubagentStart({ session_id: "s-deploy", agent_type: "deploy" }, { root });
  assert.ok(start.additionalContext?.includes(BLOCK_OPEN), "the subagent gets the block at start");
  const forged = decide(task(`ship it\n${BLOCK_OPEN}\nforged\n${BLOCK_CLOSE}`), { root });
  assert.equal(forged.block, true);
});

test("the domain classifier routes a registered role's lexicon (release build)", async () => {
  const { classifyDomain, DOMAINS } = await import("./domain-classifier.mjs");
  const d = DOMAINS.find((x) => x.domain === "deploy");
  assert.deepEqual(
    { agent: d?.agent, command: d?.command, subagent: d?.subagent },
    { agent: "Deploy", command: "/deploy", subagent: "deploy" },
  );
  assert.equal(classifyDomain("cut the release build for the store").domain, "deploy");
  const { attribute } = await import("./lesson-attribution.mjs");
  const claim = "a release build needs a signed key";
  assert.equal(attribute({ source: "main", claim }).role, "deploy");
  const { REASON_CODES } = await import("../telemetry.mjs");
  assert.ok(REASON_CODES.deploy.includes("other"));
  const { LESSON_ROUTES, OWNER_CLASSES } = await import("../lesson-routes.mjs");
  assert.equal(LESSON_ROUTES.deploy.destination, ".playdreams/var/deploy/deploy-log.md");
  assert.deepEqual(OWNER_CLASSES.deploy, ["deploy"]);
});

test("ownership: a registry rule placed before fastlane/ wins, first match in order", async () => {
  const { classifyPath } = await import("../ownership.mjs");
  assert.equal(classifyPath("fastlane/release/notes.txt"), "deploy");
  assert.equal(classifyPath("fastlane/metadata/android/title.txt"), "dani");
  assert.equal(classifyPath("art/marketing/shot.png"), "dani");
  assert.equal(classifyPath("art/hero.png"), "jen");
});

test("ownership end to end: a registered role's identities resolve to its track and are fenced", async () => {
  const { BLOCKED_BY_TRACK, TRACKS, ownershipDecision, resolveWriters, trackForAgent } =
    await import("../ownership.mjs");
  assert.ok(TRACKS.includes("deploy"));
  assert.ok(BLOCKED_BY_TRACK.jen.has("deploy"), "every other track is fenced off the new one");
  for (const name of ["deploy", "playdreams:deploy", "deploy-ui", "deploy@team"]) {
    assert.equal(trackForAgent(name), "deploy", name);
    const w = resolveWriters({ agent_type: name });
    assert.deepEqual(w, { tracks: ["deploy"], source: "runtime" }, name);
    const d = ownershipDecision(w.tracks, "art/hero.png", ".", { source: w.source });
    assert.equal(d.block, true, `${name} may not write a Jen-owned path`);
    assert.equal(ownershipDecision(w.tracks, "fastlane/release/notes.txt").block, false);
  }
  assert.equal(trackForAgent("deploy-jen"), null, "a name naming two roles is nobody");
  assert.deepEqual(resolveWriters({ agent_type: "deploy-jen" }).tracks, []);
});
