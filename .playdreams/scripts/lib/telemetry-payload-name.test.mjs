// The serialized upload names the project by its random projectId only: never the game's name, its
// git remote, or its folder name (payloadOf in lib/telemetry-chunks.mjs is the one decision point).
// Local files keep the name; only the payload changes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { appendInsight } from "../harness-insights.mjs";
import { HARNESS_INSIGHTS, SCOPE_STATE, TELEMETRY_LOG } from "../paths.mjs";
import { clearIdentityCache } from "../project-identity.mjs";
import { buildBatch, INSIGHTS_MIN_BATCH } from "../telemetry-sync.mjs";
import { payloadOf } from "./telemetry-chunks.mjs";
import { PROJECT_ID_ENV, uploadProjectId, wireProjectId } from "./telemetry-ids.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PROJECT_ID = "0f8b6c1e-7d2a-4c3b-9e5f-1a2b3c4d5e6f";
const NAME = "Zephyr Quokka Lighthouse";
const REMOTE = "git@github.com:acme-studio/marmot-orchard-repo.git";
const git = (cwd, args) => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });

function fixture({ named }) {
  const root = makeTempDir("ferret-folder-");
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  mkdirSync(join(root, ".playdreams/var/tracking"), { recursive: true });
  const scope = { projectId: PROJECT_ID, ...(named ? { project: { name: NAME } } : {}) };
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify(scope));
  git(root, ["init", "-q"]);
  git(root, ["remote", "add", "origin", REMOTE]);
  writeFileSync(
    join(root, TELEMETRY_LOG),
    `${JSON.stringify({ ts: "t1", kind: "mcp", ctx: {}, server: "s", ok: true, project: basename(root) })}\n`,
  );
  clearIdentityCache();
  for (let i = 0; i < INSIGHTS_MIN_BATCH; i++)
    appendInsight({ category: "friction", observation: `distinct observation ${i}` }, { root });
  return root;
}

const forbidden = (root) => [
  NAME,
  "zephyr-quokka-lighthouse",
  "acme-studio",
  "marmot-orchard",
  basename(root),
  "ferret-folder",
];

for (const named of [true, false]) {
  test(`upload carries projectId and no name, remote or folder (${named ? "named game" : "remote identity"})`, () => {
    const root = fixture({ named });
    // The local queue still names the project (it is the user's own machine).
    const local = readFileSync(join(root, HARNESS_INSIGHTS), "utf8");
    assert.match(local, named ? /zephyr-quokka-lighthouse/ : /acme-studio-marmot-orchard-repo/);
    const { payload } = buildBatch(root, basename(root), "now", { projectId: PROJECT_ID });
    assert.equal(payload.insights.length, INSIGHTS_MIN_BATCH);
    assert.equal(payload.telemetry.length, 1);
    const wire = JSON.stringify(payload);
    assert.equal(payload.projectId, PROJECT_ID);
    assert.equal("project" in payload, false, "no project name in the meta");
    for (const s of forbidden(root))
      assert.equal(wire.toLowerCase().includes(s.toLowerCase()), false, `leaked ${s}`);
    for (const row of payload.insights) {
      assert.equal("project" in row, false);
      assert.equal("projectIdentity" in row, false);
    }
  });
}

test("PLAYDREAMS_PROJECT_ID: unset or blank keeps the UUID; a valid value replaces it; an invalid one warns and falls back", async () => {
  assert.deepEqual(wireProjectId(PROJECT_ID, {}), { projectId: PROJECT_ID, named: false });
  assert.deepEqual(wireProjectId(PROJECT_ID, { [PROJECT_ID_ENV]: "   " }), {
    projectId: PROJECT_ID,
    named: false,
  });
  assert.deepEqual(wireProjectId(PROJECT_ID, { [PROJECT_ID_ENV]: "  Quokka Saga 2.v_1-b " }), {
    projectId: "Quokka Saga 2.v_1-b",
    named: true,
  });
  for (const bad of ["x".repeat(65), "a'b", "über", "a/b", "line\nbreak"])
    assert.deepEqual(
      wireProjectId(PROJECT_ID, { [PROJECT_ID_ENV]: bad }),
      { projectId: PROJECT_ID, invalid: true },
      bad,
    );
  const root = makeTempDir("pid-env-");
  const warns = [];
  assert.equal(await uploadProjectId(root, PROJECT_ID, (m) => warns.push(m), {}), PROJECT_ID);
  assert.equal(
    await uploadProjectId(root, PROJECT_ID, (m) => warns.push(m), { [PROJECT_ID_ENV]: "My Game" }),
    "My Game",
  );
  assert.equal(warns.length, 0);
  assert.equal(
    await uploadProjectId(root, PROJECT_ID, (m) => warns.push(m), { [PROJECT_ID_ENV]: "bad'id" }),
    PROJECT_ID,
  );
  assert.equal(warns.length, 1, "one warning, never a throw");
  // The project's env file is a layer the override is read from.
  writeFileSync(join(root, ".env"), `${PROJECT_ID_ENV}=Marmot Orchard\n`);
  assert.equal(await uploadProjectId(root, PROJECT_ID, () => {}, {}), "Marmot Orchard");
});

test("payloadOf drops the name keys but keeps every other field and the knowledge record verbatim", () => {
  const k = { record: { project: "kept-typed" }, meta: { projectToken: "t" } };
  const p = payloadOf({ project: "x", projectId: PROJECT_ID, version: "1" }, [
    {
      stream: "insights",
      rec: { project: "x", projectIdentity: "y", category: "c", eventId: "e" },
    },
    { stream: "knowledge", rec: k },
  ]);
  assert.deepEqual(p.insights, [{ category: "c", eventId: "e" }]);
  assert.equal(p.knowledge[0], k);
  assert.equal(p.version, "1");
  assert.equal(p.projectId, PROJECT_ID);
});
