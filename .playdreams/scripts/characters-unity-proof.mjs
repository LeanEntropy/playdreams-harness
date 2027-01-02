#!/usr/bin/env node
// characters-unity-proof — prove a published character works in Unity 6. In a scratch repo under the
// project tmp dir it creates a throwaway Unity project, installs the package with
// characters-engine.mjs (glTFast + Newtonsoft resolve from its dependencies), publishes the character
// (plus two face fixtures) through the plugin's publish code into Assets/Characters, runs
// CharacterImporter.ImportBatch, then the EditMode and PlayMode tests. Each check is one named proof
// test (characters-unity-proof-cs*.mjs); the package's own tests must pass too. Every Unity run
// follows the unity-batch-compile.mjs evidence rules (characters-unity-proof-run.mjs): no fresh log
// with its completion marker, or no results XML, is `unverifiable`. Only a missing Unity is
// `unverifiable` up front; the game is never written. --old-runtime then imports the same manifest once
// more with an earlier release's package (a missing release tag is `unverifiable`).
//
//   node .playdreams/scripts/characters-unity-proof.mjs --character <id> [--old-runtime v1.211.0] [--repo <root>] [--keep] [--report <json>]
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installEngine } from "./characters-engine.mjs";
import { morphKeys } from "./characters-godot-proof.mjs";
import { EYES, HEAD } from "./characters-godot-proof-checks.mjs";
import {
  FACE,
  LOADOUTS,
  LOOK,
  publishForProof,
  SOCKET,
} from "./characters-godot-proof-publish.mjs";
import { releasedRuntime } from "./characters-proof-runtime.mjs";
import { IMPORTED, judgeChecks } from "./characters-unity-proof-checks.mjs";
import { proofFiles, SPEC_FILE } from "./characters-unity-proof-cs.mjs";
import { oldPackageCheck } from "./characters-unity-proof-old.mjs";
import { quitArgs, runUnity, testArgs } from "./characters-unity-proof-run.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { unityCandidates } from "./lib/env-path-detect-editors.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { absent, EXIT, line, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "characters-unity-proof";
const PROJECT = "u"; // short: Unity's Library paths are long and Windows caps paths at 260
const EXPORT = "Assets/Characters/";
const TAMPER = "Assets/Tamper~/"; // "~": the AssetDatabase never imports it; File IO still reads it
const MORPH_TIMES = [0.25, 0.5, 0.75, 1];

/** The Unity editor: UNITY_EDITOR, else the newest Unity Hub install; null when none. */
export function resolveUnityBin(env = process.env) {
  if (env.UNITY_EDITOR) return env.UNITY_EDITOR;
  return unityCandidates({ env }).find((c) => /^6\d{3}\./.test(c.version))?.path ?? null;
}

const glbDoc = (bytes) => JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());

function buildSpec(pub) {
  const m = pub.manifest.characters;
  const ids = Object.keys(m);
  const greeting = glbDoc(pub.characters[FACE.greeting].glb);
  const track = greeting.extras.headOffset;
  const winks = glbDoc(pub.characters[FACE.winks].glb);
  const morph = morphKeys(pub.characters[FACE.greeting].glb, "Greeting", MORPH_TIMES);
  return {
    catalog: `${EXPORT}PlayDreamsCharacters.asset`,
    exportRoot: EXPORT,
    tamper: `${TAMPER}manifest.json`,
    tamperGlb: m[pub.main].files.default.path,
    main: pub.main,
    greeting: FACE.greeting,
    winks: FACE.winks,
    take: "Greeting",
    shape: "jawOpen",
    bone: greeting.nodes[track.node].name,
    node: track.node,
    headJoint: m[FACE.greeting].headOffset?.joint ?? "",
    eyeNode: winks.nodes.find((n) => n.extras?.eyeAtlas)?.name ?? "",
    socket: SOCKET.name,
    socketBone: SOCKET.bone,
    socketPos: SOCKET.pos,
    socketQuat: SOCKET.quat,
    carry: LOADOUTS.carry,
    free: LOADOUTS.free,
    item: "lantern",
    look: LOOK.id,
    lookGlow: LOOK.first.glow,
    lookOn: LOOK.first.on,
    lookTone: LOOK.first.tone,
    reference: "Packages/com.playdreams.characters/Tests/EditMode/SpringReference.json",
    faceClipPath: m[FACE.greeting].faceClips?.[0]?.path ?? "",
    ids,
    shas: ids.map((id) => m[id].files.default.sha256),
    revs: ids.map((id) => m[id].rev),
    clips: m[pub.main].clips,
    morphTimes: morph.map((k) => k.t),
    morphWeights: morph.map((k) => k.weight),
    headTimes: HEAD.times,
    headDeg: HEAD.deg,
    eyeTimes: EYES.times,
    eyeBits: EYES.bits,
  };
}

// The tamper copy: the main GLB with its last byte flipped, under a manifest naming only it.
function writeTamper(project, pub) {
  const entry = pub.manifest.characters[pub.main];
  const rel = entry.files.default.path;
  const flipped = Buffer.from(readFileSync(join(project, EXPORT, rel)));
  flipped[flipped.length - 1] ^= 0xff;
  mkdirSync(join(project, TAMPER, dirname(rel)), { recursive: true });
  writeFileSync(join(project, TAMPER, rel), flipped);
  const manifest = { ...pub.manifest, characters: { [pub.main]: entry } };
  writeFileSync(join(project, TAMPER, "manifest.json"), JSON.stringify(manifest, null, 2));
}

function editManifest(project) {
  const file = join(project, "Packages", "manifest.json");
  const m = JSON.parse(readFileSync(file, "utf8"));
  m.dependencies["com.unity.test-framework"] ??= "1.9.0";
  m.testables = ["com.playdreams.characters"];
  writeFileSync(file, `${JSON.stringify(m, null, 2)}\n`);
}

const stop = (step, r) =>
  r.status === "blocked"
    ? absent(`blocked at ${step}: ${r.reason}`)
    : verdict({
        status: r.status === "fail" ? "fail" : "unverifiable",
        reason: `${step}: ${r.reason}`,
      });

/** Run the proof → { verdict, report?, projectDir? }. */
export async function runProof({ repoRoot, characterId, oldRuntime, keep = false, deps = {} }) {
  const old = oldRuntime ? releasedRuntime(oldRuntime, "unity") : null;
  if (old?.verdict) return { verdict: old.verdict };
  const unity = deps.unityBin === undefined ? resolveUnityBin() : deps.unityBin;
  if (!unity) return { verdict: unverifiable("no Unity 6 editor; set UNITY_EDITOR") };
  const scratch = deps.scratch ?? makeProjectTempDir("cu-");
  const project = join(scratch, PROJECT);
  const logs = join(scratch, "logs");
  const run = (name, o) =>
    runUnity({
      unity,
      logFile: join(logs, `${name}.log`),
      timeoutMs: timeLimits().totalMs,
      deps,
      ...o,
    });
  try {
    mkdirSync(logs, { recursive: true });
    const created = run("create", {
      args: quitArgs(project).map((a) => (a === "-projectPath" ? "-createProject" : a)),
    });
    if (created.status === "unverifiable" && /ENOENT/.test(created.reason))
      return { verdict: unverifiable(`no Unity editor at "${unity}"; set UNITY_EDITOR`) };
    if (created.status !== "ok") return { verdict: stop("create project", created) };
    const engineVersion = /Version is '([^']+)'/.exec(created.log)?.[1] ?? "unknown";
    mkdirSync(join(scratch, ".playdreams"), { recursive: true });
    writeFileSync(
      join(scratch, ".playdreams", "config.json"),
      `${JSON.stringify({ engine: "unity", gameDir: PROJECT, unityProjectDir: PROJECT })}\n`,
    );
    const installed = installEngine({ root: scratch, engine: "unity" });
    if (installed.status !== "pass")
      return {
        verdict: verdict({ status: "fail", reason: `package install: ${installed.reason}` }),
      };
    editManifest(project);
    const exportRoot = join(project, EXPORT);
    mkdirSync(exportRoot, { recursive: true });
    const pub = await publishForProof({
      repoRoot,
      characterId,
      projectRoot: scratch,
      exportRoot,
      engine: "unity",
    });
    if (!pub)
      return {
        verdict: absent(`no character "${characterId}" in art/characters or the package fixtures`),
      };
    writeTamper(project, pub);
    for (const [rel, text] of Object.entries(proofFiles())) {
      mkdirSync(dirname(join(project, rel)), { recursive: true });
      writeFileSync(join(project, rel), text);
    }
    mkdirSync(join(project, dirname(SPEC_FILE)), { recursive: true });
    writeFileSync(join(project, SPEC_FILE), JSON.stringify(buildSpec(pub)));
    const manifestArg = [
      "-executeMethod",
      "PlayDreams.Characters.Editor.CharacterImporter.ImportBatch",
    ];
    const importOnce = (name) =>
      run(name, {
        args: quitArgs(project, [...manifestArg, "-characterManifest", `${EXPORT}manifest.json`]),
        lockPath: project,
      });
    const imported = importOnce("import");
    if (imported.status !== "ok") return { verdict: stop("ImportBatch", imported) };
    const results = {};
    for (const mode of ["EditMode", "PlayMode"]) {
      const xml = join(logs, `results-${mode}.xml`);
      const r = run(mode, { args: testArgs(project, mode, xml), results: xml, lockPath: project });
      if (r.status !== "ok") return { verdict: stop(`${mode} tests`, r) };
      results[mode] = r.results;
    }
    const count = IMPORTED.exec(imported.log);
    const checks = judgeChecks({
      results,
      imported: count ? Number(count[1]) : null,
      expected: Object.keys(pub.manifest.characters).length,
    });
    if (old)
      checks.push(
        oldPackageCheck({
          project,
          tag: oldRuntime,
          files: old.files,
          run: () => importOnce("import-old"),
          expected: Object.keys(pub.manifest.characters).length,
        }),
      );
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
          unit: "check(s) read back from Unity tests",
        });
    return { verdict: v, report, projectDir: keep ? scratch : undefined };
  } finally {
    if (!keep && !deps.scratch)
      rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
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
  loadEnvOrExit(harness); // UNITY_EDITOR may live in the harness project's root config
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
