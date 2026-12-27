// characters-godot-proof-publish — the publish half of the engine proofs (characters-godot-proof.mjs
// and characters-unity-proof.mjs). It publishes the character and two face fixtures into a scratch
// export folder through the plugin's own publish code (planPublish → publishTint → the engine's
// exporter, godot4 or unity → the digest-named install and manifest switch).
// The reviewed job is a stub of the plugin's local jobs, and the approval id is minted in-process
// here for the proof only: nothing in the MCP server or the HTTP routes can reach this module, and
// it refuses any destination outside the project tmp root, so it never writes into a real game.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gameFence } from "./characters-export-roots.mjs";
import { projectTmpRoot } from "./lib/project-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

const STOCK = fileURLToPath(new URL("../studio-plugins/characters/", import.meta.url));
const stock = (rel) => import(new URL(`../studio-plugins/characters/${rel}`, import.meta.url).href);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The socket the proof carries the lantern on, and the two loadouts it switches between.
export const SOCKET = {
  name: "mouth",
  bone: "Head",
  pos: [0, 0.0015, 0.0025],
  quat: [0, 0.6, 0, 0.8],
};
export const LOADOUTS = { carry: "Lantern walk", free: "Free" };
export const FACE = { greeting: "greeting", winks: "winks" };

/** The source GLB of `id`: the repo's own art/characters/<id>, else the packaged fixture of that id. */
export function sourceCharacter(repoRoot, id) {
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(id)) throw Error(`invalid character id "${id}"`);
  for (const [dir, fixture] of [
    [join(repoRoot, "art", "characters", id), false],
    [join(STOCK, "fixtures", id), true],
  ]) {
    if (!existsSync(join(dir, "character.json"))) continue;
    const { workspaceRev } = JSON.parse(readFileSync(join(dir, "character.json"), "utf8"));
    const rev = join(dir, "revs", workspaceRev);
    const glb = readFileSync(join(rev, "model.glb"));
    const { outputs } = JSON.parse(readFileSync(join(rev, "rev.json"), "utf8"));
    if (outputs?.glb !== `sha256:${sha(glb)}`)
      throw Error(`${id}: model.glb does not match rev.json`);
    return { glb, fixture, parent: workspaceRev };
  }
  return null;
}

// The fox fixture declares Body as its skeleton; the package corrects that input (tests/builders.mjs
// exportFox) before any review hash. A repo character publishes its own bytes unchanged.
async function reviewedGlb(src) {
  if (!src.fixture) return src.glb;
  const { exportFox } = await stock("tests/builders.mjs");
  return exportFox(src.glb);
}

// The v2 payload of the main character: one socket, a carry and a free loadout with the CC0 lantern,
// and the tail spring of fixtures/spring-reference.json when the rig has those joints.
function mainExtras(bones) {
  const lantern = readFileSync(join(STOCK, "fixtures", "lantern.glb"));
  const meta = readFileSync(join(STOCK, "fixtures", "lantern.json"));
  const itemRev = `sha256:${sha(meta)}`;
  const extras = {};
  if (bones.has(SOCKET.bone)) {
    const { bone, pos, quat } = SOCKET;
    extras.sockets = { [SOCKET.name]: { bone, pos, quat } };
    extras.loadouts = {
      [LOADOUTS.carry]: {
        mode: "carry",
        items: [{ socket: SOCKET.name, item: "lantern", itemRev }],
      },
      [LOADOUTS.free]: { mode: "free", items: [] },
    };
    extras.defaultLoadout = LOADOUTS.free;
    const item = JSON.parse(meta);
    extras.items = [
      {
        id: "lantern",
        rev: itemRev,
        license: { id: item.licence, source: item.source, author: "PlayDreams" },
        glb: lantern,
      },
    ];
  }
  const { settings: s } = JSON.parse(
    readFileSync(join(STOCK, "fixtures", "spring-reference.json"), "utf8"),
  );
  if (s.joints.every((j) => bones.has(j)))
    extras.springs = [
      {
        chain: [...s.joints],
        stiffness: s.stiffness,
        damping: s.damping,
        gravity: [0, -s.gravity, 0],
        radius: s.strandRadius,
        colliders: s.colliders.map((c) => ({
          bone: c.bone,
          radius: c.radius,
          offset: [...c.offset],
        })),
      },
    ];
  return extras;
}

// Face fixtures from the package builders: a 30° nod with a jawOpen morph key per frame (Greeting,
// over the Turn body clip), and a two-eye wink track (Winks) whose lids close at 0.2/0.6/1.0 s.
async function faceFixtures() {
  const { splitHeadFixture, atlasFixture } = await stock("tests/builders.mjs");
  const { bakeFace } = await stock("server/exporters/face.mjs");
  const take = { name: "Greeting", dur: 1, fps: 100, visemes: [], blinks: [] };
  const keys = [0, 1].map((time) => ({
    time,
    weights: { jawOpen: time },
    head: { nod: 30 * time, turn: 0, tilt: 0 },
  }));
  const greeting = bakeFace(splitHeadFixture(undefined, true), { clip: take, keys });
  const winks = bakeFace(atlasFixture(), {
    clip: {
      name: "Winks",
      dur: 2,
      fps: 100,
      visemes: [],
      blinks: [1],
      capture: {
        channels: ["eyeBlinkLeft", "eyeBlinkRight"],
        samples: [
          [0, 0, 0],
          [200, 1, 0],
          [400, 0, 0],
          [600, 0, 1],
          [800, 0, 0],
        ],
      },
    },
    keys: [{ time: 0, weights: {}, head: { nod: 0, turn: 0, tilt: 0 } }],
  });
  const clip = Buffer.from(`${JSON.stringify({ ...take, keys })}\n`);
  return [
    {
      id: FACE.greeting,
      glb: greeting,
      extras: {
        faceClips: [{ name: "Greeting", dur: 1, bytes: clip }],
        headOffset: { take: "Greeting", joint: "Rig_Head" },
      },
    },
    { id: FACE.winks, glb: winks, extras: null },
  ];
}

// The settings of a game effect that is not installed here, first and after the second publish.
export const LOOK = {
  id: "local-proof-look",
  first: { glow: 0.25, on: false, tone: "warm" },
  second: { glow: 0.75, on: true, tone: "cold" },
};

function stubJobs(jobs) {
  return {
    dispatch(_ctx, _req, kind, { id }) {
      const job = jobs.get(id);
      if (!job) throw Error("unknown job");
      if (kind === "job-review")
        return { character: job.character, lineage: structuredClone(job.lineage) };
      if (kind === "job-model") return Buffer.from(job.glb);
      throw Error(`unexpected dispatch ${kind}`);
    },
  };
}

const PROFILES = { godot: "godot4", unity: "unity" };

// The canonical form of `path`, through its deepest existing ancestor (the rest need not exist).
function canonical(path) {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync.native(abs);
  const parent = dirname(abs);
  return parent === abs ? abs : join(canonical(parent), relative(parent, abs));
}
// Strictly inside the project tmp root (where the proofs make their scratch), never a real game.
function scratchOnly(path) {
  const at = canonical(path);
  const rel = relative(canonical(projectTmpRoot()), at);
  const inside = rel !== "" && !escapesDir(rel);
  if (!inside) throw Error(`proof publish writes only into a scratch dir, not ${path}`);
}

/**
 * Publish `characterId` (plus the greeting and winks face fixtures) into `exportRoot` under
 * `projectRoot` with `engine`'s exporter → { manifest, approval, characters: { [id]: { glb, facts } },
 * main, republish() }.
 */
export async function publishForProof({
  repoRoot,
  characterId,
  projectRoot,
  exportRoot,
  engine = "godot",
}) {
  // The synthetic approval below must never reach a real game: scratch destinations only.
  scratchOnly(projectRoot);
  scratchOnly(exportRoot);
  const profile = PROFILES[engine];
  if (!profile) throw Error(`no proof exporter for engine "${engine}"`);
  const src = sourceCharacter(repoRoot, characterId);
  if (!src) return null;
  const { planPublish, publishTint } = await stock("server/publish.mjs");
  const { inspectExport } = await stock("server/inspect.mjs");
  const main = await reviewedGlb(src);
  const facts = inspectExport(main);
  const list = [
    {
      id: characterId,
      glb: main,
      extras: {
        ...mainExtras(new Set(facts.tree.map((j) => j.name))),
        extensions: { [LOOK.id]: { values: LOOK.first } },
      },
      parent: src.parent,
    },
    ...(await faceFixtures()).filter((c) => c.id !== characterId),
  ];
  const jobs = new Map();
  const extras = new Map();
  const ctx = {
    config: { engine, enablePublish: true },
    paths: { projectRoot, exportRoots: { [profile]: exportRoot } },
    contain: gameFence(projectRoot),
    generation: `characters-${engine}-proof`,
    localJobs: stubJobs(jobs),
    publishExtras: (character) => extras.get(character) ?? null,
  };
  // Proof-only: one approval id for this in-process run, never issued to or accepted from a caller.
  const approval = `apr_${randomBytes(12).toString("hex")}`;
  const characters = {};
  const inputs = new Map();
  async function publish(id, input) {
    inputs.set(id, input);
    const result = await publishTint(ctx, planPublish(ctx, undefined, input), approval);
    if (result?.status !== "published") throw Error(`publish of ${id} did not complete`);
  }
  // The same model once more, with only the effect's settings changed.
  async function republish() {
    extras.get(characterId).extensions = { [LOOK.id]: { values: LOOK.second } };
    await publish(characterId, inputs.get(characterId));
    return LOOK.second;
  }
  for (const c of list) {
    const job = `j-${sha(`job:${c.id}`).slice(0, 32)}`;
    const revision = `r1-${sha(`proof:${c.id}:${sha(c.glb)}`)}`;
    jobs.set(job, {
      character: c.id,
      glb: c.glb,
      lineage: {
        revision,
        parent: c.parent ?? "r0-legacy",
        inputs: { glb: `sha256:${sha(c.glb)}`, outfitRev: sha(`outfit:${c.id}`) },
        outputs: { glb: `sha256:${sha(c.glb)}` },
      },
    });
    extras.set(c.id, c.extras && Object.keys(c.extras).length ? c.extras : null);
    await publish(c.id, { job, revision });
    characters[c.id] = { glb: c.glb, facts: inspectExport(c.glb) };
  }
  const manifest = JSON.parse(readFileSync(join(exportRoot, "manifest.json"), "utf8"));
  return { manifest, approval, characters, main: characterId, republish };
}
