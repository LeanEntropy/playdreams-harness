// player-driven-cli — the CLI driver for the player-driven gate, split out of player-driven.mjs for the
// 300-line cap AND made engine-aware. player-driven.mjs's entry guard delegates here; the library (the
// GDScript static audit, the behavioural check, runBehavioural) stays there and is imported back.
//
// The STATIC verdict is engine-switched on `producersFor(engine).playerDriven.static`:
//   godot → auditProject (project.godot autoloads + main-scene script)
//   unity → auditUnityProject (scene/prefab-referenced MonoBehaviours + RuntimeInitializeOnLoadMethods)
//   null  → no static audit for this engine (web today): recorded staticVerdict "unavailable"
// The BEHAVIOURAL check (`--frames <pngs>`, the authoritative half) runs on ANY engine. `--run` (launch
// the real scene and capture an idle burst) is Godot-only; on Unity it exits 2 with the capture remedy.
import "./lib/script-run.mjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { resolveGameRoot, resolveProjectEngine } from "./game-dir.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { auditProject, idleVerdict, mainSceneOf, runBehavioural } from "./player-driven.mjs";
import { auditUnityProject, listProjectFiles } from "./player-driven-unity.mjs";
import { decodePng } from "./png-codec.mjs";
import { adapterFor, producersFor, skipDirRe } from "./reference-engine-adapter.mjs";
import { EXIT } from "./verdict.mjs";

const USAGE =
  "usage: player-driven.mjs [--project DIR] [--engine godot|unity|web] [--frames <png>...] " +
  "[--run [--scene S] [--burst N] [--interval-frames M] [--settle F]] [--record] [--json]\n" +
  "  static audit is engine-switched (godot autoloads / unity startup scripts); the behavioural\n" +
  "  --frames check is the authoritative half and runs on any engine. --run is Godot-only.";

export async function runCli(argv) {
  const arg = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    if (i === -1) return d;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      console.error(`--${n} needs a value`);
      process.exit(EXIT.unverifiable);
    }
    return v;
  };
  const num = (n, d) => (arg(n) === undefined ? d : Number(arg(n)));
  const json = argv.includes("--json");
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    process.exit(EXIT.pass);
  }

  const root = repoRootFrom(import.meta.url);
  loadEnvInto(root);
  const projectDir = path.resolve(arg("project", resolveGameRoot(root)));
  const engine = arg("engine") ?? resolveProjectEngine(root);

  let staticKind;
  try {
    staticKind = producersFor(engine).playerDriven.static;
  } catch {
    const reason = `unknown engine ${JSON.stringify(engine ?? null)} — resolve it with /select-engine (godot | unity | web)`;
    if (json) console.log(JSON.stringify({ ok: false, verdict: "unverifiable", reason }, null, 2));
    else console.error(`[player-driven] [?] ${reason}`);
    process.exit(EXIT.unverifiable);
  }

  // ── STATIC (engine-switched) ────────────────────────────────────────────────
  let audit;
  let staticVerdict;
  if (staticKind === "godot") {
    const projectGodotPath = path.join(projectDir, "project.godot");
    let projectGodot;
    try {
      projectGodot = readFileSync(projectGodotPath, "utf8");
    } catch (e) {
      console.error(`[player-driven] cannot read ${projectGodotPath}: ${e.message}`);
      process.exit(EXIT.unverifiable);
    }
    const inProject = (res) => path.join(projectDir, res.replace(/^res:\/\//, ""));
    audit = auditProject({
      projectGodot,
      readScript: (res) => readFileSync(inProject(res), "utf8"),
      readScene: (res) => readFileSync(inProject(res), "utf8"),
    });
    staticVerdict = audit.ok ? "clean" : "unguarded";
    audit._mainScene = mainSceneOf(projectGodot);
  } else if (staticKind === "unity") {
    const skipRe = skipDirRe(adapterFor("unity"));
    audit = auditUnityProject({
      projectRoot: projectDir,
      read: (p) => readFileSync(p, "utf8"),
      list: () => listProjectFiles(projectDir, { readdirSync, statSync, skipRe }),
    });
    staticVerdict = audit.ok ? "clean" : audit.unsupported?.length ? "unverifiable" : "unguarded";
  } else {
    audit = {
      ok: true,
      unavailable: true,
      reason: `no static audit for engine ${JSON.stringify(engine)}`,
    };
    staticVerdict = "unavailable";
  }

  // A binary/unreadable scene the static audit could not read is UNVERIFIABLE, never a fail-or-pass.
  if (staticVerdict === "unverifiable") {
    if (json)
      console.log(JSON.stringify({ ok: false, verdict: "unverifiable", static: audit }, null, 2));
    else console.error(`[player-driven] [?] ${audit.reason}`);
    process.exit(EXIT.unverifiable);
  }

  // ── BEHAVIOURAL (--frames any engine; --run Godot only) ─────────────────────
  const fi = argv.indexOf("--frames");
  const framePaths = fi === -1 ? [] : argv.slice(fi + 1).filter((a) => !a.startsWith("--"));
  let behavioural = null;
  if (framePaths.length) {
    behavioural = idleVerdict(framePaths.map((p) => decodePng(readFileSync(path.resolve(p)))));
    behavioural.ok = behavioural.verdict === "player-driven";
    behavioural.pngPaths = framePaths.map((p) => path.resolve(p));
  } else if (argv.includes("--run")) {
    if (staticKind !== "godot") {
      const remedy =
        "--run launches a Godot scene; this engine has no headless scene runner here. Capture an " +
        "idle burst through the `unity-capture` skill (8 frames, 1 s apart, no input) then " +
        "`--frames <pngs> --record`.";
      if (json)
        console.log(
          JSON.stringify({ ok: false, verdict: "unverifiable", reason: remedy }, null, 2),
        );
      else console.error(`[player-driven] [?] ${remedy}`);
      process.exit(EXIT.unverifiable);
    }
    const scene = arg("scene", audit._mainScene);
    if (!scene) {
      console.error("[player-driven] no run/main_scene in project.godot and no --scene given");
      process.exit(EXIT.unverifiable);
    }
    const { runCapture } = await import("./run-capture.mjs");
    behavioural = await runBehavioural({
      projectDir,
      godotBin: process.env.GODOT_BIN || "godot",
      scene,
      burst: num("burst", 8),
      intervalFrames: num("interval-frames", 30),
      settleFrames: num("settle", 30),
      captureFn: runCapture,
    });
  }

  // The behavioural check is authoritative; the static audit is a pre-filter. BOTH must pass, and a
  // behavioural check that was never RUN is reported as absent — never quietly as a pass.
  const ok = audit.ok && behavioural?.ok === true;
  const result = {
    ok,
    engine,
    static: audit,
    behavioural: behavioural ?? {
      verdict: "not-run",
      ok: false,
      reason:
        "no behavioural check ran (pass --run or --frames) — the static audit alone cannot clear a build",
    },
  };

  if (argv.includes("--record")) {
    const rec = stampFreshness(
      {
        ok,
        verdict: behavioural?.verdict ?? "not-run",
        staticVerdict,
        reason: `${audit.reason} | ${result.behavioural.reason}`,
        pngPaths: behavioural?.pngPaths ?? [],
      },
      { featureId: readFeatureId(root), root },
    );
    const w = writeVerifyRecord("playerDriven", rec, { root });
    if (!w.ok) console.error(`[player-driven] WARNING: could not record: ${w.error}`);
  }

  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`[player-driven] ${ok ? "[V]" : "[X]"} ${result.behavioural.reason}`);
    console.log(`[player-driven] static (${engine}): ${audit.reason}`);
    for (const a of audit.autoloads ?? [])
      for (const u of a.unguarded ?? [])
        console.log(
          `  [X] ${a.name ?? a.file} ${u.entry} -> ${u.activation}: ${u.detail}\n      ${u.line}`,
        );
  }
  process.exit(ok ? EXIT.pass : EXIT.fail);
}

// Direct invocation (`node player-driven-cli.mjs …`) also works, for symmetry with run-capture-cli.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  runCli(process.argv.slice(2));
