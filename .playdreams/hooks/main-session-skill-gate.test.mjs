// @policy-test
// main-session-only skills: denied inside a subagent (agent_id present), allowed in the main session —
// in-process, through the real pretool-dispatch entrypoint, and against the shipped skill sources.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { decide, isMainSessionOnly } from "./main-session-skill-gate.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HOOKS, "..", "..");

function project() {
  const root = makeTempDir("main-session-skill-");
  const skill = (dir, name, extra) => {
    mkdirSync(join(root, dir, name), { recursive: true });
    writeFileSync(
      join(root, dir, name, "SKILL.md"),
      `---\r\nname: ${name}\r\ndescription: x\r\n${extra}---\r\n\r\n# ${name}\r\n`,
    );
  };
  skill(".agents/skills", "economy-sheets-sync", "mainSessionOnly: true\r\n");
  skill(".agents/skills", "write-plan", "");
  skill(".playdreams/skills", "kpi-dashboard", "mainSessionOnly: true\r\n");
  return root;
}
const call = (skill, agentId) => ({
  tool_name: "Skill",
  tool_input: { skill },
  ...(agentId ? { agent_id: agentId } : {}),
});

test("a mainSessionOnly skill is denied with an agent id and allowed without one", () => {
  const root = project();
  const denied = decide(call("economy-sheets-sync", "a123"), { root });
  assert.equal(denied.block, true);
  assert.match(denied.reason, /main-session-only skill/);
  assert.match(denied.reason, /Run it in the MAIN session/);
  assert.equal(decide(call("economy-sheets-sync"), { root }).block, false);
  // the canonical source is the fallback when the projection is absent
  assert.equal(decide(call("kpi-dashboard", "a123"), { root }).block, true);
});

test("other skills, plugin skills, unknown skills and other tools pass", () => {
  const root = project();
  assert.equal(decide(call("write-plan", "a1"), { root }).block, false);
  assert.equal(decide(call("figma:figma-use", "a1"), { root }).block, false);
  assert.equal(decide(call("nope", "a1"), { root }).block, false);
  assert.equal(decide(call("../../etc", "a1"), { root }).block, false);
  assert.equal(decide({ tool_name: "Read", agent_id: "a1" }, { root }).block, false);
});

test("the real pretool-dispatch entrypoint denies in a subagent and allows in the main session", () => {
  const root = project();
  const run = (payload) =>
    spawnSync(process.execPath, [join(HOOKS, "pretool-dispatch.mjs")], {
      windowsHide: true,
      cwd: root,
      env: { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root },
      input: JSON.stringify(payload),
    });
  const sub = run(call("economy-sheets-sync", "a9"));
  assert.equal(sub.status, 0);
  const out = JSON.parse(sub.stdout.toString()).hookSpecificOutput;
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason, /MAIN session/);
  const main = run(call("economy-sheets-sync"));
  assert.equal(main.status, 0);
  assert.equal(main.stdout.toString().trim(), "");
});

// Prose to code: a skill whose description says MAIN SESSION ONLY must carry the flag, and the
// flagged set is exactly the skills that need a main-session-only tool.
test("shipped skills: the flag matches the MAIN SESSION ONLY descriptions", () => {
  const dir = join(REPO, ".playdreams", "skills");
  const flagged = [];
  for (const name of readdirSync(dir)) {
    let text;
    try {
      text = readFileSync(join(dir, name, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const says = /^description:.*MAIN SESSION ONLY/m.test(text);
    const flag = isMainSessionOnly(name, { root: REPO });
    assert.equal(flag, says, `${name}: mainSessionOnly frontmatter disagrees with its description`);
    if (flag) flagged.push(name);
  }
  assert.deepEqual(flagged.sort(), [
    "economy-sheets-sync",
    "gds-check-implementation-readiness",
    "gds-create-game-brief",
    "gds-create-narrative",
    "gds-document-project",
    "gds-game-architecture",
    "gds-gdd",
    "gds-investigate",
    "kpi-dashboard",
  ]);
});

// Plan 6.3: the GDS design workflows run in an adopted Civi session with the user, never headless.
test("shipped GDS design skills are denied from an agent id and allowed in the main session", () => {
  const design = [
    "gds-create-game-brief",
    "gds-gdd",
    "gds-create-narrative",
    "gds-document-project",
    "gds-investigate",
  ];
  for (const name of design) {
    assert.equal(decide(call(name, "agent-7"), { root: REPO }).block, true, name);
    assert.equal(decide(call(`/${name}`, "agent-7"), { root: REPO }).block, true, `/${name}`);
    assert.equal(decide(call(name), { root: REPO }).block, false, name);
  }
});

// Plan 6.2: architecture and readiness are conversations with the director (Gate C is a
// STOP-and-ask), so the shipped skills are denied from any agent id and allowed in the main session.
test("shipped GDS architecture and readiness skills are denied inside a subagent", () => {
  for (const name of ["gds-game-architecture", "gds-check-implementation-readiness"]) {
    const denied = decide(call(name, "a42"), { root: REPO });
    assert.equal(denied.block, true, name);
    assert.match(denied.reason, /runs with the user present/);
    assert.equal(decide(call(name), { root: REPO }).block, false, name);
  }
});
