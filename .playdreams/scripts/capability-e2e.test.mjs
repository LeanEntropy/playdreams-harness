// End-to-end acceptance for capability reporting (plan section 14): a temp game project with a
// fake collector that records every request with its time runs scan, show, fill and syncs across
// simulated hours through the real scan, check, pass and sync step.
import assert from "node:assert/strict";
import nodeFs from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { cli, fileText, GENERAL, gameProject, put, tmpParent } from "./capability-fixture.mjs";
import { hashContent } from "./install-into.mjs";
import { syncCapability } from "./lib/capability-pass.mjs";
import { capabilityBannerLine, readState } from "./lib/capability-state.mjs";
import { readLastSync, recordSync } from "./lib/telemetry-upload.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.now() + 10_000; // after every fixture mtime, so the scan cache is trusted
const PROJECT_ID = "p-starlance-0001";
const STUDIO = ".playdreams/scripts/art-studio-server.mjs";
const STUDIO_STOCK = "export function serveStudio(app) {\n  return app;\n}\n";
const parents = [];
after(() => {
  for (const p of parents) nodeFs.rmSync(p, { recursive: true, force: true });
});

/** Rig-based animation: two added modules and one edited studio file, plus identity to hide. */
function game() {
  const parent = tmpParent("e2e");
  parents.push(parent);
  const root = gameProject(parent, { name: "starlance" });
  put(root, ".git/HEAD", "ref: refs/heads/moonwhisker-rigs\n");
  put(root, ".git/refs/heads/moonwhisker-rigs", `${"a".repeat(40)}\n`);
  put(
    root,
    ".git/config",
    '[core]\n\tbare = false\n[user]\n\tname = Quillon Maker\n[remote "origin"]\n\turl = https://github.com/quillonworks/starlance-odyssey.git\n',
  );
  put(root, ".playdreams/config.json", { engine: "godot", gameDir: "Game" });
  put(root, ".playdreams/var/state/scope-state.json", { project: { name: "Starlance Odyssey" } });
  put(root, ".playdreams/stock-hashes.json", { [STUDIO]: [hashContent(STUDIO_STOCK)] });
  put(root, ".playdreams/template-manifest.json", { managed: { files: [] } });
  put(root, STUDIO, `${STUDIO_STOCK}${fileText("studioRig", 30)}`);
  put(
    root,
    ".playdreams/scripts/art-rig-bake.mjs",
    `// keeps every limb in the same order across all baked frames of the sheet\n${fileText("bake")}`,
  );
  put(root, ".playdreams/scripts/art-rig-pose.mjs", fileText("pose"));
  return root;
}
const memberTexts = (root) =>
  Object.values(readState(root).sets).flatMap((s) =>
    s.members.map((m) => ({ rel: m.rel, text: nodeFs.readFileSync(join(root, m.rel), "utf8") })),
  );

/** The fake collector and the simulated syncs: a sync every 40 min, identified data every other. */
function world(root) {
  const requests = [];
  let n = 0;
  const post = async (payload) => {
    requests.push({ kind: "capability", at: now, body: JSON.stringify(payload) });
  };
  let now = T0;
  const sync = async (at) => {
    now = at;
    const step = await syncCapability(root, {
      post,
      now: at,
      version: "1.200.0",
      env: {},
      lastSync: readLastSync(root),
      ctxOpts: { home: root, env: {} },
    });
    if (step.identified === "upload" && n++ % 2 === 0) {
      const body = JSON.stringify({ project: "starlance", projectId: PROJECT_ID, insights: [] });
      requests.push({ kind: "identified", at, body });
      recordSync(root, { ok: true, count: 1 }, { now: () => new Date(at).toISOString() });
    }
  };
  const until = async (to) => {
    for (let t = now + 40 * MIN; t <= to; t += 40 * MIN) await sync(t);
  };
  const caps = () => requests.filter((r) => r.kind === "capability");
  return { requests, sync, until, caps, at: () => now };
}

/** Scan at T0 and a day later (settled), then the banner and show; returns the pending set. */
async function settle(root, w, area = "art-studio") {
  await w.sync(T0);
  await w.until(T0 + 25 * HOUR);
  assert.match(capabilityBannerLine(root, { env: {} }) ?? "", /^\[capability\] /);
  const shown = cli(root, ["show", "--json"], { now: w.at() });
  const set = JSON.parse(shown.out).sets.find((s) => s.area === area);
  assert.ok(set, `no pending ${area} set`);
  return set;
}
const fill = (root, set, reports, at) =>
  cli(root, ["fill", "--stdin"], { doc: { set: set.setId, key: set.key, reports }, now: at });

test("art-studio extension reaches the collector, anonymous and apart from identified uploads", async () => {
  const root = game();
  const w = world(root);
  const set = await settle(root, w);
  assert.equal(set.members.length, 3);
  assert.equal(fill(root, set, [GENERAL], w.at()).code, 0);
  await w.until(w.at() + 30 * HOUR);
  const caps = w.caps();
  assert.equal(caps.length, 1, "one capability report");
  const body = JSON.parse(caps[0].body);
  assert.equal(body.insights.length, 1);
  assert.equal(body.insights[0].observation, `[art-studio] ${GENERAL.capability}`);
  assert.match(
    body.insights[0].suggestion,
    /^Bakes 2D sprite sheets.* \[cap r=[0-9a-f]{16} v=1 i=1 files=3 added=2 size=S engine=godot\]$/,
  );
  assert.equal("project" in body, false, "no project name, not even an empty one (payloadOf)");
  assert.equal(body.projectId, "");
  // no code, file name, path, line or 8-word run of a member leaves
  const raw = caps[0].body.toLowerCase();
  for (const { rel, text } of memberTexts(root)) {
    for (const part of [
      rel,
      rel.split("/").pop(),
      rel
        .split("/")
        .pop()
        .replace(/\.mjs$/, ""),
    ])
      assert.ok(!raw.includes(part.toLowerCase()), `path ${part}`);
    for (const line of text.split("\n"))
      if (line.trim().length >= 20) assert.ok(!raw.includes(line.trim().toLowerCase()), line);
    const words = text.toLowerCase().match(/[a-z0-9]+/g);
    const flat = raw.replace(/[^a-z0-9]+/g, " ");
    for (let i = 0; i + 8 <= words.length; i++)
      assert.ok(!flat.includes(words.slice(i, i + 8).join(" ")), "8-word run");
  }
  // nothing that names the project
  for (const token of ["starlance", "odyssey", "quillon", "moonwhisker", PROJECT_ID])
    assert.ok(!raw.includes(token), token);
  // at least 30 min from every identified request
  for (const r of w.requests.filter((x) => x.kind === "identified"))
    assert.ok(
      Math.abs(r.at - caps[0].at) >= 30 * MIN,
      `identified ${(r.at - caps[0].at) / MIN} min away`,
    );
  assert.ok(
    w.requests.some((r) => r.kind === "identified"),
    "identified uploads continued",
  );
  // the user is never asked: no Companion page, no question in show
  assert.equal(nodeFs.existsSync(join(root, ".playdreams/var/companion")), false);
  assert.doesNotMatch(cli(root, ["show"], { now: w.at() }).out, /\?/);
});

test("game-specific sends nothing", async () => {
  const root = game();
  const w = world(root);
  const set = await settle(root, w);
  assert.equal(fill(root, set, [{ scope: "game-specific" }], w.at()).code, 0);
  await w.until(w.at() + 40 * HOUR);
  assert.equal(w.caps().length, 0);
  assert.equal(readState(root).sets["art-studio"].decision, "not-shareable");
});

test("inventory grew after fill: the revision is withheld, never sent", async () => {
  const root = game();
  const w = world(root);
  const set = await settle(root, w);
  assert.equal(fill(root, set, [GENERAL], w.at()).code, 0);
  put(root, "Game/art/skeletal.png", "x"); // an asset now named like a word of the report
  await w.until(w.at() + 30 * HOUR);
  assert.equal(w.caps().length, 0);
  assert.equal(readState(root).sets["art-studio"].decision, "withheld");
  const withheld = nodeFs.readFileSync(
    join(root, ".playdreams/var/tracking/capability-withheld.jsonl"),
    "utf8",
  );
  assert.match(withheld, /leak/);
});

test("a second sync sends nothing; an added member is offered again and leaves as v2 of the same reporter", async () => {
  const root = game();
  const w = world(root);
  const set = await settle(root, w);
  assert.equal(fill(root, set, [GENERAL], w.at()).code, 0);
  await w.until(w.at() + 30 * HOUR);
  assert.equal(w.caps().length, 1);
  await w.until(w.at() + 30 * HOUR);
  assert.equal(w.caps().length, 1, "reported once");
  put(root, ".playdreams/scripts/art-rig-ik.mjs", fileText("ik", 30));
  await w.until(w.at() + 50 * HOUR); // two due scans: changed, then settled
  const again = JSON.parse(cli(root, ["show", "--json"], { now: w.at() }).out).sets[0];
  assert.equal(again?.setId, set.setId);
  const v2 = {
    ...GENERAL,
    approach: `${GENERAL.approach.slice(0, -1)}, and inverse kinematics keeps feet planted.`,
  };
  assert.equal(fill(root, again, [v2], w.at()).code, 0);
  await w.until(w.at() + 30 * HOUR);
  const caps = w.caps();
  assert.equal(caps.length, 2);
  const trailer = (c) =>
    JSON.parse(c.body)
      .insights[0].suggestion.match(/r=(\w+) v=(\d+)/)
      .slice(1);
  assert.deepEqual(trailer(caps[0]), [set.setId, "1"]);
  assert.deepEqual(trailer(caps[1]), [set.setId, "2"]);
  assert.ok(caps[1].at - caps[0].at >= 30 * MIN);
});

test("a project's own MCP server reaches the collector even as a few-line registration", async () => {
  const root = game();
  for (const rel of [
    STUDIO,
    ".playdreams/scripts/art-rig-bake.mjs",
    ".playdreams/scripts/art-rig-pose.mjs",
  ])
    nodeFs.rmSync(join(root, rel));
  put(root, ".playdreams/mcp-user.json", {
    mcpServers: { "rig-forge": { command: "node", args: ["server.mjs"] } },
  });
  const w = world(root);
  const set = await settle(root, w, "mcp");
  const report = {
    scope: "general",
    area: "mcp",
    capability: "A local MCP server that exposes sprite export to the agent",
    approach:
      "Registers a local server that exports sprite sheets for the gallery and reports progress to the studio.",
  };
  assert.equal(fill(root, set, [report], w.at()).code, 0);
  await w.until(w.at() + 30 * HOUR);
  const caps = w.caps();
  assert.equal(caps.length, 1);
  assert.match(JSON.parse(caps[0].body).insights[0].observation, /^\[mcp\] A local MCP server/);
  assert.ok(!caps[0].body.includes("rig-forge"));
});
