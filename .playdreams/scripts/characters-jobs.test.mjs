import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createStudioJobs,
  JOBS_MIN_NODE,
  jobActorName,
  jobsAvailability,
  linkJobActor,
  loadSqlite,
  mcpJobActor,
  registryReviewed,
} from "./characters-jobs.mjs";
import { STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const rec = (sha, actor, extra = {}) => ({
  artId: `a-${sha.slice(0, 4)}`,
  file: { sha256: sha },
  actor,
  deleted: null,
  ...extra,
});

test("registryReviewed trusts a model digest only from a registry record with an actor", () => {
  const human = { type: "human", name: "cli", via: "cli", sessionId: null };
  const unknown = { type: "unknown", name: null, via: "scan", sessionId: null };
  let records = new Map([[1, rec(SHA, human)]]);
  const reviewed = registryReviewed(() => records);
  assert.equal(reviewed({ id: "fox", model: SHA }), true);
  assert.equal(reviewed({ id: "fox", model: OTHER }), false);
  assert.equal(reviewed({ id: "fox" }), false);
  assert.equal(reviewed({ id: "fox", model: SHA.toUpperCase() }), false);
  // Scanned (actor unknown), actor-less and deleted records grant nothing; reads are fresh.
  records = new Map([[1, rec(SHA, unknown)]]);
  assert.equal(reviewed({ model: SHA }), false);
  records = new Map([[1, rec(SHA, null)]]);
  assert.equal(reviewed({ model: SHA }), false);
  records = new Map([[1, rec(SHA, human, { deleted: { at: "x" } })]]);
  assert.equal(reviewed({ model: SHA }), false);
  // A registry that cannot be read grants nothing.
  const broken = registryReviewed(() => {
    throw Error("Incomplete art registry");
  });
  assert.equal(broken({ model: SHA }), false);
});

// Was the plugin's "user"/"jen" names; Task 6 hands the plugin the harness actor objects.
test("job actors: the page is the studio UI actor, a link must be a live Jen link", () => {
  assert.deepEqual(jobActorName(STUDIO_UI_ACTOR), { ...STUDIO_UI_ACTOR });
  assert.equal(jobActorName({ type: "agent", name: "x", via: "mcp" }), null);
  const links = [
    { linkId: "lnk_jen", role: "jen" },
    { linkId: "lnk_other", role: null },
  ];
  const hub = { has: (id) => links.some((l) => l.linkId === id), list: () => links };
  const actor = linkJobActor(hub);
  assert.deepEqual(actor("lnk_jen"), { type: "agent", name: "jen", via: "mcp" });
  assert.equal(actor("lnk_other"), null);
  assert.equal(actor("lnk_gone"), null);
});

// Task 7: an MCP write records the hook-stamped caller (art-actor.mjs actorFor); Jen's link stays Jen.
test("MCP job actor: Jen's link is Jen, else the hook-stamped caller, else none", () => {
  const links = [{ linkId: "lnk_jen", role: "jen" }];
  const link = linkJobActor({ has: (id) => links.some((l) => l.linkId === id), list: () => links });
  const chat = { owns: (linkId, chatId) => chatId === "c1" && !!linkId };
  const login = () => "octo";
  const meta = (extra) => ({ via: "mcp", linkId: "lnk_other", ...extra });
  assert.deepEqual(mcpJobActor(link, meta({ actor: "agent:jen" }), { chat, login }), {
    type: "agent",
    name: "jen",
    via: "mcp",
  });
  assert.deepEqual(mcpJobActor(link, meta({ actor: "orchestrator" }), { chat, login }), {
    type: "orchestrator",
    name: null,
    via: "mcp",
  });
  assert.deepEqual(
    mcpJobActor(link, meta({ actor: "persona:jen", chatId: "c1" }), { chat, login }),
    {
      type: "persona",
      name: "jen",
      via: "chat",
      by: "octo",
    },
  );
  // The host-marked Jen link wins over whatever the call was stamped with.
  assert.deepEqual(
    mcpJobActor(link, meta({ linkId: "lnk_jen", actor: "orchestrator" }), { chat, login }),
    {
      type: "agent",
      name: "jen",
      via: "mcp",
    },
  );
  // No stamp (no hook ran), a forged human or an unknown class: no actor, so the write is refused.
  for (const actor of [undefined, "human:me", "agent:unknown", "bogus"])
    assert.equal(mcpJobActor(link, meta({ actor }), { chat, login }), null, String(actor));
  assert.equal(mcpJobActor(link, undefined, { chat, login }), null);
});

test("createStudioJobs starts jobs only when the toggle is on, and stops them when it goes off", async () => {
  const settings = { jobs: false };
  const calls = [];
  let probes = 0;
  const studio = { repoRoot: "/repo" };
  const enable = async (s, opts) => {
    calls.push({ s, opts });
    return async () => calls.push("stopped");
  };
  const jobs = createStudioJobs({
    studio,
    hub: { has: () => false, list: () => [] },
    enable,
    readSettings: () => settings,
    host: async () => {
      probes++;
      return { blenderBin: "C:\\Blender\\blender.exe", sqlite: { DatabaseSync: class {} } };
    },
    present: async () => true,
    records: () => new Map(),
  });
  assert.deepEqual(await jobs.sync(), { enabled: false, reason: "off", blender: true });
  assert.equal(calls.length, 0, "off by default: nothing starts");
  assert.equal(probes, 0, "off: Blender is never started to probe it");
  settings.jobs = true;
  assert.deepEqual(await jobs.sync(), { enabled: true, reason: null, blender: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].s, studio);
  assert.equal(calls[0].opts.blender, "C:\\Blender\\blender.exe");
  assert.deepEqual(calls[0].opts.pageActor, { ...STUDIO_UI_ACTOR });
  assert.equal(typeof calls[0].opts.reviewed, "function");
  assert.equal(typeof calls[0].opts.actorForLink, "function");
  await jobs.sync(); // already running: no second start
  assert.equal(calls.length, 1);
  settings.jobs = false;
  await jobs.sync();
  assert.deepEqual(calls.at(-1), "stopped");
  assert.deepEqual(jobs.availability(), { enabled: false, reason: "off", blender: true });
});

test("createStudioJobs reports no Blender and old Node, and never starts then", async () => {
  const enable = async () => {
    throw Error("must not start");
  };
  const make = (host) =>
    createStudioJobs({
      studio: {},
      hub: { has: () => false, list: () => [] },
      enable,
      readSettings: () => ({ jobs: true }),
      host,
      records: () => new Map(),
    });
  const sqlite = { DatabaseSync: class {} };
  assert.deepEqual(await make(async () => ({ blenderBin: null, sqlite })).sync(), {
    enabled: false,
    reason: "no-blender",
    blender: false,
  });
  assert.deepEqual(await make(async () => ({ blenderBin: "b", sqlite: null })).sync(), {
    enabled: false,
    reason: "needs-node-22.13",
    blender: true,
  });
});

test("loadSqlite returns DatabaseSync on this Node", async () => {
  const sqlite = await loadSqlite();
  assert.equal(typeof sqlite?.DatabaseSync, "function");
  assert.equal(JOBS_MIN_NODE, "22.13.0");
});

test("jobsAvailability maps settings, sqlite and Blender to a reason", () => {
  const sqlite = { DatabaseSync: class {} };
  const on = { jobs: true };
  assert.deepEqual(jobsAvailability({ settings: { jobs: false }, blenderBin: "b", sqlite }), {
    enabled: false,
    reason: "off",
  });
  assert.deepEqual(jobsAvailability({ settings: on, blenderBin: "b", sqlite: null }), {
    enabled: false,
    reason: "needs-node-22.13",
  });
  assert.deepEqual(jobsAvailability({ settings: on, blenderBin: null, sqlite }), {
    enabled: false,
    reason: "no-blender",
  });
  assert.deepEqual(jobsAvailability({ settings: on, blenderBin: "b", sqlite }), {
    enabled: true,
    reason: null,
  });
  // Missing settings is the default: off.
  assert.equal(jobsAvailability({ blenderBin: "b", sqlite }).reason, "off");
});
