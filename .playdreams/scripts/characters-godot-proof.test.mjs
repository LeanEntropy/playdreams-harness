import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runArgs, runProof } from "./characters-godot-proof.mjs";
import {
  CHECK_IDS,
  DIGEST_ERROR,
  judge,
  parseProof,
  SPRING,
} from "./characters-godot-proof-checks.mjs";
import { importSidecar, proofScript, SPEC_FILE } from "./characters-godot-proof-scene.mjs";

const LOADOUTS = { carry: "Lantern walk", free: "Free" };
const entry = {
  rev: `r1-${"a".repeat(64)}`,
  outfitRev: "b".repeat(64),
  files: {
    default: { path: `fox/fox.${"c".repeat(64)}.glb`, sha256: "c".repeat(64), decoders: [] },
  },
  clips: ["Walk", "Idle"],
  sockets: {
    mouth: { bone: "Head", pos: [0, 0.0015, 0.0025], quat: [0, 0.6, 0, 0.8] },
  },
  defaultLoadout: "Free",
};
const manifest = { schemaVersion: 2, characters: { fox: entry }, items: {} };
const expect = {
  manifest,
  main: "fox",
  bones: 51,
  morph: [{ t: 0.5, weight: 0.5 }],
  loadouts: LOADOUTS,
};

function good() {
  return {
    metas: {
      fox: {
        playdreams_character: "fox",
        playdreams_revision: entry.rev,
        playdreams_outfit: entry.outfitRev,
        playdreams_sha256: entry.files.default.sha256,
        playdreams_clips: ["Walk", "Idle"],
        // Godot's JSON reads every number as a float; key order is its own.
        playdreams_sockets: {
          mouth: {
            quat: [0.0, 0.6, 0.0, 0.8],
            bone: "Head",
            pos: [0.0, 0.0015, 0.0025],
          },
        },
        playdreams_default_loadout: "Free",
      },
    },
    bones: 51,
    clips: [
      { name: "Walk", loops: 2, moved: 0.4 },
      { name: "Idle", loops: 3, moved: 0.1 },
    ],
    face: [{ t: 0.5, weight: 0.4999 }],
    head_bound: true,
    head: [30, 15, 15, 0].map((deg, i) => ({ t: [1, 0.5, 0.5, 0][i], deg: deg + 0.01 })),
    eyes_bound: true,
    open: [
      [255, 255, 255],
      [255, 255, 255],
    ],
    eyes: [
      {
        t: 0.2,
        bits: 1,
        pixels: [
          [126, 104, 90],
          [255, 255, 255],
        ],
      },
      {
        t: 0.6,
        bits: 2,
        pixels: [
          [255, 255, 255],
          [40, 20, 10],
        ],
      },
      {
        t: 1,
        bits: 3,
        pixels: [
          [126, 104, 90],
          [40, 20, 10],
        ],
      },
      {
        t: 1.08,
        bits: 0,
        pixels: [
          [255, 255, 255],
          [255, 255, 255],
        ],
      },
    ],
    socket: { found: true, pos_error: 0, basis_error: 0 },
    loadout: {
      setup: true,
      carry: true,
      free: true,
      placed_carry: 1,
      placed_free: 0,
      current: "Free",
      changed: ["Free", "Lantern walk", "Free"],
    },
    springs: { built: true, deviations: [1.1, 2.5, 0.3, 0.00001] },
  };
}
const statusOf = (checks) => Object.fromEntries(checks.map((c) => [c.id, c.status]));
const run = (proof, extra = {}) =>
  statusOf(judge({ proof, expect, tamper: `ERROR: ${DIGEST_ERROR} for res://x`, ...extra }));

test("parseProof reads the one PROOF line and nothing else", () => {
  assert.deepEqual(parseProof('Godot Engine v4.8\nPROOF {"bones":3}\n'), { bones: 3 });
  assert.equal(parseProof("Godot Engine v4.8\n"), null);
  assert.equal(parseProof("PROOF {not json"), null);
});

test("every check passes on values read back from a good run, and they are exactly the ten", () => {
  const checks = judge({ proof: good(), expect, tamper: `ERROR: ${DIGEST_ERROR} for res://x` });
  assert.deepEqual(
    checks.map((c) => c.id),
    CHECK_IDS,
  );
  assert.ok(
    checks.every((c) => c.status === "pass" && c.detail),
    JSON.stringify(checks),
  );
});

test("each check fails on its own broken value", () => {
  const cases = [
    [
      "import",
      (p) => {
        p.metas.fox.playdreams_revision = "r1-other";
      },
    ],
    [
      "import",
      (p) => {
        delete p.metas.fox.playdreams_sockets;
      },
    ],
    [
      "import",
      (p) => {
        p.metas.fox.playdreams_springs = [];
      },
    ],
    [
      "skeleton",
      (p) => {
        p.bones = 50;
      },
    ],
    [
      "body-clips",
      (p) => {
        p.clips.pop();
      },
    ],
    [
      "body-clips",
      (p) => {
        p.clips[0].loops = 1;
      },
    ],
    [
      "body-clips",
      (p) => {
        p.clips[1].moved = 0;
      },
    ],
    [
      "face-clip",
      (p) => {
        p.face[0].weight = 0.52;
      },
    ],
    [
      "head-offset",
      (p) => {
        p.head[1].deg = 15.6;
      },
    ],
    [
      "head-offset",
      (p) => {
        p.head_bound = false;
      },
    ],
    [
      "eye-atlas",
      (p) => {
        p.eyes[3].bits = 3;
      },
    ],
    [
      "eye-atlas",
      (p) => {
        p.eyes[0].pixels[0] = [255, 255, 255];
      },
    ],
    [
      "eye-atlas",
      (p) => {
        p.eyes_bound = false;
      },
    ],
    [
      "socket",
      (p) => {
        p.socket.pos_error = 2e-4;
      },
    ],
    [
      "socket",
      (p) => {
        p.socket.found = false;
      },
    ],
    [
      "loadout",
      (p) => {
        p.loadout.placed_carry = 0;
      },
    ],
    [
      "loadout",
      (p) => {
        p.loadout.changed.push("Free");
      },
    ],
    [
      "springs",
      (p) => {
        p.springs.deviations = [SPRING.move / 2, 0];
      },
    ],
    [
      "springs",
      (p) => {
        p.springs.deviations[3] = SPRING.settle * 2;
      },
    ],
    [
      "springs",
      (p) => {
        p.springs.built = false;
      },
    ],
  ];
  for (const [id, breakIt] of cases) {
    const p = good();
    breakIt(p);
    const status = run(p);
    assert.equal(status[id], "fail", `${id} after ${breakIt}`);
    assert.equal(Object.values(status).filter((s) => s === "fail").length, 1, `only ${id} fails`);
  }
});

test("the digest check needs Godot's own refusal; an engine error fails the clips; no PROOF fails all", () => {
  assert.equal(run(good(), { tamper: "Godot Engine v4.8\n" }).digest, "fail");
  assert.equal(run(good(), { errors: ["SCRIPT ERROR: boom"] })["body-clips"], "fail");
  assert.ok(Object.values(run(null)).every((s) => s === "fail"));
});

test("a missing Godot is unverifiable, never a pass, and nothing is published", async () => {
  const none = await runProof({ repoRoot: ".", characterId: "fox", deps: { godotBin: null } });
  assert.equal(none.verdict.status, "unverifiable");
  const enoent = await runProof({
    repoRoot: ".",
    characterId: "fox",
    deps: {
      godotBin: "no-such-godot",
      spawn: () => ({ error: Object.assign(new Error("x"), { code: "ENOENT" }) }),
    },
  });
  assert.equal(enoent.verdict.status, "unverifiable");
});

test("the script reads its inputs from the spec file and the sidecar binds the addon importer", () => {
  const gd = proofScript();
  for (const s of [
    `res://${SPEC_FILE}`,
    "SpringsScript.build(",
    "loadout.apply_loadout(",
    "offset.bind(",
    "lids.bind(",
    'print("PROOF "',
  ])
    assert.ok(gd.includes(s), s);
  assert.equal(/^ {2,}\S/m.test(gd), false, "GDScript indentation is tabs only");
  assert.ok(
    importSidecar().includes(
      'import_script/path="res://addons/playdreams_characters/character_import.gd"',
    ),
  );
  assert.deepEqual(runArgs("/p").slice(-2), ["-s", "res://proof.gd"]);
});

test("the proof-only approval is unreachable from MCP and HTTP: only the proof runners import it", () => {
  const scripts = fileURLToPath(new URL(".", import.meta.url));
  const importers = [];
  const needle = new RegExp(`(?:from|import\\()\\s*["'][^"']*${"characters-godot-proof"}-publish`);
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name) && needle.test(readFileSync(p, "utf8")))
        importers.push(p.slice(scripts.length).replaceAll("\\", "/"));
    }
  };
  walk(scripts);
  walk(fileURLToPath(new URL("../studio-plugins/", import.meta.url)));
  const runners = ["characters-godot-proof.mjs", "characters-unity-proof.mjs"]; // + its own test
  assert.deepEqual(importers.sort(), [...runners, "characters-proof-scratch.test.mjs"].sort());
});
