import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  gitUserNames,
  looksSecret,
  projectNames,
  scrubBatch,
  scrubString,
} from "./outbound-scrub.mjs";
import { makeTempDir } from "./test-tmp.mjs";

// Secret-shaped fixtures are ASSEMBLED at runtime, so no literal key shape sits in the repo.
const j = (...p) => p.join("");
const GH = j("gh", "p_", "Zx9", "Qw8".repeat(8), "Lm7Kp");
const AWS = j("AK", "IA", "Q7W3E5R1T9Y2U4I6");
const OPENAI = j("sk", "-proj-", "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9");
const RANDOM_KEY = j("Xq7", "Lp2Zr9", "Vb4Nt6Mk8Hs1Jd3Fg5Wc0"); // mixed case + digits, 27 chars
const HEX_KEY = j("da8e637dee2bc4", "3278bd00873a3237191bcd"); // 36 hex chars

const leakyBatch = () => ({
  project: "my-game",
  projectId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  version: "1.167.0",
  sentAt: "2026-10-23T00:00:00.000Z",
  telemetry: [
    {
      ts: "t1",
      kind: "mcp",
      eventId: "e1",
      server: "s",
      query: "C:\\Users\\alice\\proj\\art\\tile.png",
    },
    { ts: "t2", kind: "mcp", eventId: "e2", error: "ENOENT /home/alice/game/a.json" },
    { ts: "t3", kind: "agent", eventId: "e3", note: "ping jane.doe@example.com about it" },
    { ts: "t4", kind: "mcp", eventId: "e4", note: "authored by Alice today" },
  ],
  insights: [
    {
      ts: "t5",
      eventId: "e5",
      fingerprint: "abc",
      category: "gotcha",
      observation: `fetch https://user:hunter2@api.example.com/x?token=${RANDOM_KEY}&page=2 failed`,
      suggestion: `rotate ${GH} and ${AWS}; also ${OPENAI}`,
    },
  ],
  costs: [
    {
      ts: "c1",
      eventId: "e6",
      provider: "runcomfy",
      model: "blackforestlabs/flux-3/image-edit",
      requestId: "3e1f2b8c9d0a4b5c6d7e8f9a0b1c2d3e4f5a6b7c",
      note: `key ${HEX_KEY} in \\\\server\\share\\secret.txt and ~/notes/x.md`,
    },
  ],
  runs: [
    { ts: "r1", eventId: "e7", task: "gpt-image-2-2025-04-15-preview at flux-2/dev/text-to-image" },
  ],
  decisions: [],
  replies: [],
});

test("an adversarial batch ships none of its leaks, and every event still arrives", () => {
  const { payload, scrubbed, total } = scrubBatch(leakyBatch(), { userNames: ["Alice"] });
  const wire = JSON.stringify(payload);
  for (const leak of [
    "Users",
    "/home/",
    "jane.doe@example.com",
    "Alice",
    "alice",
    "hunter2",
    RANDOM_KEY,
    GH,
    AWS,
    OPENAI,
    HEX_KEY,
    "\\\\server",
    "~/notes",
  ])
    assert.ok(!wire.includes(leak), `leaked: ${leak}`);
  for (const k of ["telemetry", "insights", "costs", "runs"])
    assert.equal(payload[k].length, leakyBatch()[k].length, `${k}: no row dropped`);
  for (const d of ["path", "email", "user", "urlCredential", "urlToken", "secret"])
    assert.ok(scrubbed[d] > 0, `${d} counted`);
  assert.equal(
    total,
    Object.values(scrubbed).reduce((a, b) => a + b, 0),
  );
});

test("identity, ids, model ids and ordinary text survive untouched", () => {
  const { payload } = scrubBatch(leakyBatch(), { userNames: ["Alice"] });
  assert.equal(payload.project, "my-game");
  assert.equal(payload.projectId, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(payload.telemetry[0].eventId, "e1");
  assert.equal(payload.insights[0].fingerprint, "abc");
  assert.equal(payload.costs[0].model, "blackforestlabs/flux-3/image-edit");
  assert.equal(
    payload.costs[0].requestId,
    "3e1f2b8c9d0a4b5c6d7e8f9a0b1c2d3e4f5a6b7c",
    "an *Id key is exempt",
  );
  assert.equal(payload.runs[0].task, "gpt-image-2-2025-04-15-preview at flux-2/dev/text-to-image");
  assert.equal(payload.telemetry[0].query, "tile.png", "a path keeps its basename");
  assert.match(payload.insights[0].observation, /api\.example\.com\/x\?token=\[redacted\]&page=2/);
});

test("the user name is matched as a whole word only", () => {
  const counts = {};
  assert.equal(
    scrubString("maximum Max max", counts, { userRes: [/(?<![A-Za-z0-9])max(?![A-Za-z0-9])/gi] }),
    "maximum [user] [user]",
  );
});

test("looksSecret: keys yes; UUIDs, words and model names no", () => {
  assert.ok(looksSecret(RANDOM_KEY));
  assert.ok(looksSecret(HEX_KEY));
  assert.ok(!looksSecret("0f8fad5b-d9cb-469f-a165-70867728950e"));
  assert.ok(!looksSecret("gpt-image-2-2025-04-15-preview"));
  assert.ok(!looksSecret("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"));
});

test("gitUserNames: the configured name, [] when git has none", () => {
  assert.deepEqual(
    gitUserNames(".", () => "Alice\n"),
    ["Alice"],
  );
  assert.deepEqual(
    gitUserNames(".", () => {
      throw new Error("no git");
    }),
    [],
  );
});

test("a model id survives the whole sync path; a path in the model field is still scrubbed", async () => {
  const { COST_LEDGER } = await import("../paths.mjs");
  const { collectEntries } = await import("../telemetry-sync.mjs");
  const root = makeTempDir("pd-model-id-");
  const ledger = join(root, COST_LEDGER);
  mkdirSync(dirname(ledger), { recursive: true });
  const rows = [
    "blackforestlabs/flux-3/image-edit",
    "blackforestlabs/flux-2/dev/text-to-image",
    "gpt-image-2",
    "C:\\Users\\jane\\models\\private.safetensors",
    "/home/jane/models/private.safetensors",
  ].map((model, i) =>
    JSON.stringify({ ts: `t${i}`, provider: "runcomfy", model, outcome: "pass" }),
  );
  writeFileSync(ledger, `${rows.join("\n")}\n`);
  const { entries } = collectEntries(root, { projectId: "p" });
  const costs = entries.filter((e) => e.stream === "costs").map((e) => e.rec);
  const { payload } = scrubBatch({ costs });
  assert.deepEqual(
    payload.costs.map((c) => c.model),
    [
      "blackforestlabs/flux-3/image-edit",
      "blackforestlabs/flux-2/dev/text-to-image",
      "gpt-image-2",
      "private.safetensors",
      "private.safetensors",
    ],
  );
  assert.ok(!JSON.stringify(payload).includes("jane"));
});

test("MODEL_ID: provider ids pass, paths and secrets in `model` do not", () => {
  const keep = (model) => scrubBatch({ costs: [{ model }] }).payload.costs[0].model === model;
  assert.ok(keep("blackforestlabs/flux-3/image-edit"));
  assert.ok(keep("flux-2/dev/text-to-image"));
  assert.ok(!keep("/models/x/y"));
  assert.ok(!keep("~/models/x"));
  assert.ok(!keep(OPENAI));
});

// --- project names: a note may name the harness, never the project ---------------------------

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const scrubNote = (observation, names) =>
  scrubBatch({ insights: [{ observation }] }, { projectNames: names }).payload.insights[0]
    .observation;

test("projectNames: folder, main checkout, ledger name, engine names and every store title", () => {
  const parent = makeTempDir("pd-names-");
  const root = join(parent, "ferret-worktree");
  put(root, ".playdreams/config.json", JSON.stringify({ gameDir: "Game" }));
  put(root, ".playdreams/var/state/scope-state.json", '{"project":{"name":"Quokka Ledger"}}');
  put(root, "Game/project.godot", '[application]\n\nconfig/name="Zephyr \\"Z\\" Harbor"\n');
  put(root, "Game/ProjectSettings/ProjectSettings.asset", "  productName: Osprey Tide\r\n");
  put(root, "Game/package.json", '{"name":"@acme/walrus-drift"}');
  put(root, "fastlane/metadata/android/en-US/title.txt", "Lantern Keeper\n");
  put(root, "Game/fastlane/metadata/de-DE/name.txt", "Laternen Wacht\n");
  assert.deepEqual(projectNames(root, join(parent, "marmot-orchard")).sort(), [
    "Lantern Keeper",
    "Laternen Wacht",
    "Osprey Tide",
    "Quokka Ledger",
    'Zephyr "Z" Harbor',
    "ferret-worktree",
    "marmot-orchard",
    "walrus-drift",
  ]);
});

test("a note keeps none of the project's names", () => {
  const root = join(makeTempDir("pd-names-"), "ferret-folder");
  put(root, "project.godot", 'config/name="Zephyr Quokka"\n');
  put(root, "fastlane/metadata/android/en-US/title.txt", "Captain's Lantern: Tides");
  const note = {
    observation: "In ferret-folder the export of Zephyr Quokka failed (C:\\dev\\ferret-folder)",
    suggestion: "Captain's Lantern: Tides needs a check; see captain-s-lantern-tides",
    attachment: { body: "zephyr_quokka" },
  };
  const { payload, scrubbed } = scrubBatch(
    { insights: [note] },
    { projectNames: projectNames(root) },
  );
  assert.deepEqual(payload.insights[0], {
    observation: "In [project] the export of [project] failed ([project])",
    suggestion: "[project] needs a check; see [project]",
    attachment: { body: "[project]" },
  });
  assert.equal(scrubbed.project, 6);
});

test("spelling variants of a name are caught, whole names only, the longest name first", () => {
  for (const name of ["Moon Harbor", "moon-harbor", "MoonHarbor", "moon_harbor"])
    for (const v of ["Moon Harbor", "moon-harbor", "MOON_HARBOR", "MoonHarbor", "moonharbor"])
      assert.equal(scrubNote(`the ${v} build`, [name]), "the [project] build", `${name}: ${v}`);
  assert.equal(scrubNote("moon_harbor_player.gd", ["Moon Harbor"]), "[project]_player.gd");
  const other = "honeymoon harbors, the moon over a harbor, moonharbors";
  assert.equal(scrubNote(other, ["Moon Harbor"]), other);
  assert.equal(
    scrubNote("Moon Harbor Saga", ["Moon Harbor", "Moon Harbor Saga"]),
    "[project]",
    "no half-replaced name",
  );
});

test("a generic or very short project name leaves fields and normal text unchanged", () => {
  const row = {
    engine: "web",
    genre: "casual/puzzle",
    observation:
      "the web game export broke in a puzzle game on godot; my game test, tower-defense demo, abc",
  };
  for (const name of [
    ...["web", "game", "Game", "godot", "Unity", "phaser", "puzzle", "tower-defense", "abc", ""],
    ...["web-game", "my-game", "PuzzleGame", "New Game Project", "Tower Defense Demo", null],
    "playdreams-harness",
  ]) {
    const { payload, total } = scrubBatch({ insights: [row] }, { projectNames: [name] });
    assert.deepEqual(payload.insights[0], row, String(name));
    assert.equal(total, 0, String(name));
  }
});

test("the fields reports group by keep their value whatever the project is called", () => {
  const v = "ferret-check";
  const row = {
    ...{ kind: "tool-run", via: "skill", name: v, skill: v, tool: v, server: v, provider: v },
    ...{ model: v, outcome: "ok", failReason: v, category: v },
    ctx: { engine: "godot", genre: v, stage: v, lane: "production" },
  };
  const { payload, total } = scrubBatch({ telemetry: [row] }, { projectNames: [v] });
  assert.deepEqual(payload.telemetry[0], row);
  assert.equal(total, 0);
  assert.equal(scrubNote(`${v} broke`, [v]), "[project] broke");
});

test("projectNames: missing or broken project files cause no error", () => {
  const root = join(makeTempDir("pd-names-"), "ferret-folder");
  assert.deepEqual(projectNames(root), ["ferret-folder"]);
  put(root, "project.godot", "config/name=\n\u0000garbage");
  put(root, "package.json", "{ not json");
  put(root, ".playdreams/config.json", "{ not json");
  put(root, "ProjectSettings/ProjectSettings.asset", "productName:\n  other: x\n");
  put(root, "fastlane/metadata", "a file where a folder belongs");
  assert.deepEqual(projectNames(root), ["ferret-folder"]);
});
