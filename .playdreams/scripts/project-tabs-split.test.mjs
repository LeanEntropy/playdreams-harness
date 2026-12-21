// The studio host's split_parts trust (plan 2026-12-20, Task 8 follow-up): a split runs on the same
// trust as the other Blender jobs, the local jobs toggle on and the input model's digest a live
// art-registry record naming an actor. Every run goes to an injected Blender runner; nothing spawns.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fixture } from "../studio-plugins/characters/tests/builders.mjs";
import { createStudioJobs, loadSqlite } from "./characters-jobs.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { enableCharacterJobs, projectActions } from "./project-tabs.mjs";

// A skinned two-face quad: the smallest model a split can cut into two elements.
function quad() {
  const bin = Buffer.alloc(124);
  const pos = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0];
  const uv = [0, 0, 1, 0, 0, 1, 1, 1];
  const index = [0, 1, 2, 2, 1, 3];
  for (const [i, x] of pos.entries()) bin.writeFloatLE(x, i * 4);
  for (const [i, x] of uv.entries()) bin.writeFloatLE(x, 48 + i * 4);
  for (const [i, x] of index.entries()) bin.writeUInt16LE(x, 80 + i * 2);
  for (let i = 0; i < 4; i++) bin[108 + i * 4] = 255;
  const views = [
    [0, 48],
    [48, 32],
    [80, 12],
    [92, 16],
    [108, 16],
  ];
  return fixture(
    {
      animations: undefined,
      skins: [{ joints: [1] }],
      scene: 0,
      nodes: [{ mesh: 0, skin: 0 }, {}],
      bufferViews: views.map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: 0, TEXCOORD_0: 1, JOINTS_0: 3, WEIGHTS_0: 4 }, indices: 2 },
          ],
        },
      ],
      accessors: [
        {
          count: 4,
          type: "VEC3",
          componentType: 5126,
          bufferView: 0,
          min: [0, 0, 0],
          max: [1, 1, 0],
        },
        { count: 4, type: "VEC2", componentType: 5126, bufferView: 1 },
        { count: 6, type: "SCALAR", componentType: 5123, bufferView: 2 },
        { count: 4, type: "VEC4", componentType: 5121, bufferView: 3 },
        { count: 4, type: "VEC4", componentType: 5121, bufferView: 4, normalized: true },
      ],
    },
    bin,
  );
}

function repo() {
  const root = makeTempDir("tabs-split-");
  const rev = "r0-legacy";
  const dir = join(root, "art", "characters", "hero");
  const folder = join(dir, "revs", rev);
  mkdirSync(folder, { recursive: true });
  const glb = quad();
  const model = hash("sha256", glb);
  writeFileSync(
    join(dir, "character.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "hero",
      name: "Hero",
      role: "player",
      kind: "biped",
      tags: [],
      sourceArtIds: [],
      workspaceRev: rev,
    }),
  );
  writeFileSync(join(folder, "model.glb"), glb);
  writeFileSync(
    join(folder, "rev.json"),
    JSON.stringify({
      id: rev,
      parent: null,
      inputs: { script: "test", scriptHash: `sha256:${model}` },
      outputs: { glb: `sha256:${model}` },
    }),
  );
  return { root, rev, model };
}

const action = (name) => projectActions.find((a) => a.name === name);

async function host(t, { jobs, registered }) {
  const toggle = { jobs };
  const { root, rev, model } = repo();
  const studio = { repoRoot: root, projectGeneration: "g1", projectLive: () => true };
  const linkId = "lnk_split";
  const hub = { has: (id) => id === linkId, list: () => [{ linkId, role: "jen" }] };
  const calls = [];
  const run = async (opts) => {
    calls.push(opts.script);
    return { ok: false, reason: "stub" };
  };
  const records = new Map(
    registered ? [["a1", { file: { sha256: model }, actor: { type: "agent", name: "jen" } }]] : [],
  );
  const sqlite = await loadSqlite();
  const studioJobs = createStudioJobs({
    studio,
    hub,
    enable: (s, opts) => enableCharacterJobs(s, { ...opts, run }),
    readSettings: () => ({ jobs: toggle.jobs }),
    records: () => records,
    host: async () => ({ blenderBin: join(root, "no-blender", "blender.exe"), sqlite }),
    present: async () => false,
  });
  await studioJobs.sync();
  // Stop the jobs (closing their database) before the temp repo is removed.
  t.after(async () => {
    await studioJobs.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const meta = { via: "mcp", linkId };
  const deps = { studio, target: { root } };
  // A read action runs with no checkout target; a write names this repo's checkout.
  const call = (name, args) =>
    action(name).handler(args, action(name).scope === "read" ? { studio } : deps, meta);
  // Saved element labels: two faces, two elements (the page's own draft writer).
  const { register } = await import("../studio-plugins/characters/plugin.mjs");
  const get = {};
  const paths = { characters: join(root, "art", "characters") };
  register({
    paths,
    generation: "g1",
    auth: { checkRequest: () => ({ ok: true }) },
    routes: { get: (k, f) => (get[k] = f) },
  });
  const view = await get.elements({}, new URLSearchParams({ id: "hero", rev, sha: model }));
  const tool = {};
  register({ paths, canWrite: () => true, mcp: { bind: (k, f) => (tool[k] = f) } });
  const labels = [5, 3];
  const { labelsSha } = await tool.char_draft({
    id: "hero",
    kind: "elements",
    payload: { rev, sha: model, previous: "", topoHash: view.topoHash, labels, initial: labels },
  });
  const split = () =>
    call("char_job", { id: "hero", action: "split_parts", params: { rev, model, labelsSha } });
  return { split, calls, call, toggle };
}

async function settle(call, id) {
  for (let i = 0; i < 400; i++) {
    const s = await call("char_job_status", { id });
    if (s.state !== "running" && s.state !== "queued") return s;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw Error("job did not settle");
}

test("split_parts is refused while the local jobs toggle is off", async (t) => {
  const { split, calls } = await host(t, { jobs: false, registered: true });
  await assert.rejects(split());
  assert.deepEqual(calls, []);
});

test("a job request after the toggle is switched off is refused at admission, before any sync", async (t) => {
  const { split, calls, toggle } = await host(t, { jobs: true, registered: true });
  toggle.jobs = false;
  await assert.rejects(split());
  assert.deepEqual(calls, []);
});

test("split_parts is refused for an input model the art registry does not name", async (t) => {
  const { split, calls } = await host(t, { jobs: true, registered: false });
  await assert.rejects(split());
  assert.deepEqual(calls, []);
});

test("split_parts reaches the Blender runner when jobs are on and the input is registered", async (t) => {
  const { split, calls, call } = await host(t, { jobs: true, registered: true });
  let job;
  await assert.doesNotReject(async () => {
    job = await split();
  });
  assert.equal(job.action, "split_parts");
  assert.equal((await settle(call, job.id)).state, "failed", "the stub runner fails the job");
  assert.equal(calls.length, 1);
  assert.match(calls[0], /split_parts\.py$/);
});
