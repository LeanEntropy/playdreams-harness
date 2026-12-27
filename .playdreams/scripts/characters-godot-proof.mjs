#!/usr/bin/env node
// characters-godot-proof — prove a published character works in Godot. In a scratch repo under the
// project tmp dir it publishes the character (plus two face fixtures) through the plugin's publish
// code, installs the addon with characters-engine.mjs, runs Godot's import pass, then a `-s` script
// that drives the scenes with the addon and prints one PROOF line. Ten checks: import metas, digest
// refusal of a one-byte-flipped GLB, skeleton, body clips, face clip, head offset, eye atlas, socket,
// loadout and springs. Then an exported game reads the settings of a game effect after a publish that
// changed only those, and --old-runtime repeats the ten checks with an earlier release's addon. The game
// is never written; only a missing Godot, or a missing release tag, is `unverifiable`.
//
//   node .playdreams/scripts/characters-godot-proof.mjs --character <id> [--old-runtime v1.211.0] [--repo <root>] [--keep] [--report <json>]
import "./lib/script-run.mjs";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installEngine } from "./characters-engine.mjs";
import { EYES, HEAD, judge, parseProof, runErrors } from "./characters-godot-proof-checks.mjs";
import { extensionsCheck, oldRuntimeCheck } from "./characters-godot-proof-extensions.mjs";
import {
  FACE,
  LOADOUTS,
  LOOK,
  publishForProof,
  SOCKET,
} from "./characters-godot-proof-publish.mjs";
import {
  importSidecar,
  projectGodot,
  proofScript,
  SCRIPT_FILE,
  SPEC_FILE,
} from "./characters-godot-proof-scene.mjs";
import { releasedRuntime } from "./characters-proof-runtime.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { resolveGodotBin } from "./lib/godot-bin.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { importArgs } from "./run-smoke.mjs";
import { absent, EXIT, line, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "characters-godot-proof";
const EXPORT = "characters";
const MORPH_TIMES = [0.25, 0.5, 0.75, 1];

export const runArgs = (dir) => [
  "--headless",
  "--path",
  dir,
  "--fixed-fps",
  "60",
  "--quit-after",
  "3000",
  "-s",
  `res://${SCRIPT_FILE}`,
];

function glbParts(bytes) {
  const end = 20 + bytes.readUInt32LE(12);
  return {
    doc: JSON.parse(bytes.subarray(20, end).toString("utf8")),
    bin: bytes.subarray(end + 8),
  };
}

function floats({ doc, bin }, index) {
  const a = doc.accessors[index];
  const view = doc.bufferViews[a.bufferView];
  const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type];
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return Array.from({ length: a.count * width }, (_, i) => bin.readFloatLE(start + 4 * i));
}

/** The take's jawOpen weight at each time, linearly sampled from the GLB's own morph channel. */
export function morphKeys(glb, take, times) {
  const parts = glbParts(glb);
  const anim = parts.doc.animations.find((a) => a.name === take);
  const channel = anim.channels.find((c) => c.target.path === "weights");
  const sampler = anim.samplers[channel.sampler];
  const input = floats(parts, sampler.input);
  const output = floats(parts, sampler.output);
  const width = output.length / input.length;
  return times.map((t) => {
    const i = input.findIndex((x) => x >= t - 1e-6);
    if (i <= 0) return { t, weight: output[0] };
    const f = (t - input[i - 1]) / (input[i] - input[i - 1]);
    return {
      t,
      weight: output[(i - 1) * width] + (output[i * width] - output[(i - 1) * width]) * f,
    };
  });
}

const LATE = "Godot did not finish in time, so nothing was judged";

function godot(spawnFn, bin, args) {
  const r = spawnFn(bin, args, {
    encoding: "utf8",
    timeout: timeLimits().startMs,
    windowsHide: true,
  });
  return { error: r.error, exitCode: r.status, output: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

function godotProject(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "project.godot"), projectGodot());
}

function buildSpec(pub) {
  const m = pub.manifest.characters;
  const greeting = glbParts(pub.characters[FACE.greeting].glb).doc;
  const track = greeting.extras.headOffset;
  const winks = glbParts(pub.characters[FACE.winks].glb).doc;
  const eyeNode = winks.nodes.findIndex((n) => n.extras?.eyeAtlas);
  const springs = m[pub.main].springs ?? [];
  return {
    main: pub.main,
    export: `res://${EXPORT}`,
    scenes: Object.fromEntries(
      Object.entries(m).map(([id, e]) => [id, `res://${EXPORT}/${e.files.default.path}`]),
    ),
    greeting: {
      id: FACE.greeting,
      mesh: "Head",
      shape: "jawOpen",
      take: "Greeting",
      body: "Turn",
      hold: 0.5,
      joint: track.node,
      bone: greeting.nodes[track.node].name,
      morph_times: MORPH_TIMES,
      head_times: HEAD.times,
    },
    winks: { id: FACE.winks, mesh: winks.nodes[eyeNode].name, times: EYES.times },
    socket: { ...SOCKET },
    loadouts: LOADOUTS,
    look: LOOK.id,
    tip: springs.length ? springs[0].chain.at(-1) : "",
    jolt: 1,
  };
}

/** Run the proof → { verdict, report, projectDir? }. */
export async function runProof({ repoRoot, characterId, oldRuntime, keep = false, deps = {} }) {
  const old = oldRuntime ? releasedRuntime(oldRuntime, "godot") : null;
  if (old?.verdict) return { verdict: old.verdict };
  const bin =
    deps.godotBin === undefined
      ? resolveGodotBin({ root: repoRootFrom(import.meta.url) })
      : deps.godotBin;
  if (!bin) return { verdict: unverifiable("no Godot executable; set GODOT_BIN") };
  const spawnFn = deps.spawn ?? spawnSync;
  const version = godot(spawnFn, bin, ["--version"]);
  if (version.error?.code === "ENOENT")
    return { verdict: unverifiable(`no Godot executable at "${bin}"; set GODOT_BIN`) };
  const engineVersion = version.output.trim().split(/\r?\n/)[0];
  const scratch = deps.scratch ?? makeProjectTempDir("char-godot-proof-");
  try {
    const game = join(scratch, "game");
    const exportRoot = join(game, EXPORT);
    mkdirSync(join(scratch, ".playdreams"), { recursive: true });
    writeFileSync(
      join(scratch, ".playdreams", "config.json"),
      `${JSON.stringify({ engine: "godot", gameDir: "game" })}\n`,
    );
    godotProject(game);
    mkdirSync(exportRoot);
    const installed = installEngine({ root: scratch, engine: "godot" });
    if (installed.status !== "pass")
      return { verdict: verdict({ status: "fail", reason: `addon install: ${installed.reason}` }) };
    const pub = await publishForProof({ repoRoot, characterId, projectRoot: scratch, exportRoot });
    if (!pub)
      return {
        verdict: absent(`no character "${characterId}" in art/characters or the package fixtures`),
      };
    for (const e of Object.values(pub.manifest.characters))
      writeFileSync(join(exportRoot, `${e.files.default.path}.import`), importSidecar());
    const spec = buildSpec(pub);
    writeFileSync(join(game, SPEC_FILE), JSON.stringify(spec));
    writeFileSync(join(game, SCRIPT_FILE), proofScript());
    // The tamper project: the same addon and manifest, the main GLB with its last byte flipped.
    const tamper = join(scratch, "tamper");
    godotProject(tamper);
    cpSync(join(game, "addons"), join(tamper, "addons"), { recursive: true });
    const rel = pub.manifest.characters[pub.main].files.default.path;
    mkdirSync(join(tamper, EXPORT, dirname(rel)), { recursive: true });
    copyFileSync(join(exportRoot, "manifest.json"), join(tamper, EXPORT, "manifest.json"));
    const flipped = Buffer.from(readFileSync(join(exportRoot, rel)));
    flipped[flipped.length - 1] ^= 0xff;
    writeFileSync(join(tamper, EXPORT, rel), flipped);
    writeFileSync(join(tamper, EXPORT, `${rel}.import`), importSidecar());
    const imported = godot(spawnFn, bin, importArgs(game));
    if (imported.error?.code === "ETIMEDOUT") return { verdict: unverifiable(LATE) };
    if (imported.error)
      return {
        verdict: verdict({
          status: "fail",
          reason: `the Godot import pass failed to run: ${imported.error.code ?? imported.error.message}`,
        }),
      };
    const tampered = godot(spawnFn, bin, importArgs(tamper));
    const run = godot(spawnFn, bin, runArgs(game));
    if ([tampered, run].some((r) => r.error?.code === "ETIMEDOUT"))
      return { verdict: unverifiable(LATE) };
    const proof = parseProof(run.output);
    const errors = runErrors(`${imported.output}\n${run.output}`);
    const expect = {
      manifest: pub.manifest,
      main: pub.main,
      bones: pub.characters[pub.main].facts.tree.length,
      morph: morphKeys(pub.characters[FACE.greeting].glb, "Greeting", MORPH_TIMES),
      loadouts: LOADOUTS,
    };
    const checks = judge({ proof, expect, tamper: tampered.output, errors });
    if (run.exitCode !== 0)
      checks.push({
        id: "exit",
        status: "fail",
        detail: `Godot exited ${run.exitCode ?? "with no status (timeout?)"}`,
      });
    const start = (args) => godot(spawnFn, bin, args);
    checks.push(await extensionsCheck({ game, pub, run: start, glb: join(exportRoot, rel) }));
    if (old) {
      const files = old.files;
      expect.manifest = JSON.parse(readFileSync(join(exportRoot, "manifest.json"), "utf8"));
      checks.push(
        oldRuntimeCheck({
          scratch,
          game,
          tag: oldRuntime,
          files,
          run: start,
          runArgs,
          expect,
          tamper: tampered.output,
        }),
      );
    }
    const failed = checks.filter((c) => c.status !== "pass");
    const report = { tool: TOOL, engineVersion, checks };
    const v = failed.length
      ? verdict({
          status: "fail",
          checked: checks.length - failed.length,
          of: checks.length,
          unit: "check(s)",
          reason: failed.map((c) => `${c.id}: ${c.detail}`).join(" | "),
        })
      : verdict({
          status: "pass",
          checked: checks.length,
          of: checks.length,
          unit: "check(s) read back from Godot",
        });
    return { verdict: v, report, proof, projectDir: keep ? scratch : undefined };
  } finally {
    if (!keep && !deps.scratch)
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (name) => (argv.indexOf(name) >= 0 ? argv[argv.indexOf(name) + 1] : undefined);
  const characterId = flag("--character");
  if (!characterId) {
    console.error(
      `usage: node .playdreams/scripts/${TOOL}.mjs --character <id> [--old-runtime <tag>] [--repo <root>] [--keep] [--report <json>]`,
    );
    process.exit(1);
  }
  const harness = repoRootFrom(import.meta.url);
  loadEnvOrExit(harness); // GODOT_BIN lives in the harness project's root config
  const repoRoot = flag("--repo") ? resolve(flag("--repo")) : harness;
  const r = await runProof({
    repoRoot,
    characterId,
    oldRuntime: flag("--old-runtime"),
    keep: argv.includes("--keep"),
  });
  if (r.projectDir) console.log(`[${TOOL}] proof project kept at ${r.projectDir}`);
  if (flag("--report") && r.report) {
    const out = resolve(flag("--report"));
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(r.report, null, 2)}\n`);
  }
  if (r.report) for (const c of r.report.checks) console.log(`  ${c.status} ${c.id}: ${c.detail}`);
  console.log(line(TOOL, r.verdict));
  process.exit(EXIT[r.verdict.status]);
}
