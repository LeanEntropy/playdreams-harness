// run-capture-shot — `run-capture.mjs --shot <id>`: capture a NAMED, reproducible shot from
// <gameDir>/shots.json (godot-shots.mjs) through the harness-shipped driver godot/shot_driver.gd.
// Unlike a label capture it needs NO Screenshot autoload and nothing installed in the project: the
// driver is passed by absolute path, so `--project <dir>` captures any Godot project from a harness
// checkout. Writes <gameDir>/screenshots/shots/<id>[-<tag>].png plus a <png>.json sidecar holding
// everything needed to reproduce it (shot hash, resolved def, Godot version, renderer, sizes, frame
// counters, project commit). Determinism: --fixed-fps pins the delta, the global RNG is seeded, no
// input is sent, and the sidecar carries no timestamp.
// Result JSON on stdout; exit pass 0 | verdict-no 1 | unverifiable 2 | tool-failed 4 (verdict.mjs).
import "./lib/script-run.mjs";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captureProvenance } from "./capture-provenance.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { readConfig, resolveGameRoot } from "./game-dir.mjs";
import { godotShotSidecar, loadGodotShots, resolveShot } from "./godot-shots.mjs";
import { CAPTURE_DRAIN_GRACE_MS } from "./lib/capture-timeout.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { importCacheStatus, warmupIfStale } from "./lib/godot-import.mjs";
import {
  captureUserDirFn,
  createIsolatedUserDir,
  withIsolatedUser,
} from "./lib/isolated-user-dir.mjs";
import { guardRunnerCli } from "./lib/runner-cli.mjs";
import { killTree, spawnSmokeChild, tailLines } from "./lib/smoke-child.mjs";
import { timeLimits } from "./lib/time-limits.mjs";
import { declareOutcome, installCrashGuard, runnerOutcome } from "./lib/verdict-outcome.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";
import { decodePng } from "./png-codec.mjs";
import { EXIT } from "./verdict.mjs";

export const SHOT_USAGE =
  "usage: run-capture.mjs --shot <id> [--project <game dir>] [--tag <suffix>] [--timeout-ms N] [--import-timeout-ms N]\n" +
  "  --shared-user uses real saves. By default each shot gets a private user:// (--isolate-user).\n" +
  "  --shot: a shot id from <gameDir>/shots.json (schema: godot-shots.mjs)\n" +
  "  --project: capture this Godot project instead of the installed game dir (no harness install needed)\n" +
  "  --tag: suffix the output name, e.g. --tag before -> screenshots/shots/<id>-before.png";
export const SHOT_CLI_SPEC = {
  usage: SHOT_USAGE,
  booleans: ["isolate-user", "shared-user"],
  values: ["shot", "project", "tag"],
  timeout: true,
  importTimeout: true,
  checks: { tag: (v) => (/^[a-z0-9][a-z0-9-]*$/i.test(v) ? null : "--tag must be kebab-case") },
};
export const DRIVER_GD = fileURLToPath(new URL("./godot/shot_driver.gd", import.meta.url));
export const SHOTS_OUT_REL = path.join("screenshots", "shots");

// Pure: the Godot argv. Engine flags precede --script; the shot rides after a bare `--` as base64
// JSON (no quoting hazards on any shell), read by the driver from get_cmdline_user_args().
export function shotArgs({ projectDir, resolved, outPath, runId, driver = DRIVER_GD }) {
  const { width, height } = resolved.viewport;
  const b64 = Buffer.from(JSON.stringify(resolved), "utf8").toString("base64");
  return [
    "--path",
    projectDir,
    "--position",
    "5000,5000", // windowed, since headless renders nothing; on Windows the spawn hides it (captureArgs)
    "--fixed-fps",
    String(resolved.fps),
    "--resolution",
    `${width}x${height}`,
    "--script",
    driver,
    "--",
    `--shot=${b64}`,
    `--out=${outPath}`,
    `--run-id=${runId}`,
  ];
}

// Pure: this run's markers. Lines carrying another run id are ignored (a stale child's output).
export function parseShotOutput(stdout, runId) {
  const out = { saved: null, error: null, info: null };
  for (const line of String(stdout).split(/\r?\n/)) {
    const info = /^\[SHOT-INFO\] (\{.*\})\s*$/.exec(line);
    if (info) {
      try {
        const j = JSON.parse(info[1]);
        if (j.run_id === runId) out.info = j;
      } catch {}
      continue;
    }
    const m = /^\[SHOT\] (saved|error)=(.*) run_id=(\S*)\s*$/.exec(line);
    if (m && m[3] === runId) out[m[1] === "saved" ? "saved" : "error"] = m[2];
  }
  return out;
}

export function outPathFor(projectDir, id, tag) {
  return path.join(projectDir, SHOTS_OUT_REL, `${id}${tag ? `-${tag}` : ""}.png`);
}

// Create the output dir inside the project; keep Godot's importer out of it (a .gdignore) unless
// the project already ignores screenshots/.
export function ensureShotsDir(projectDir) {
  const dir = path.join(projectDir, SHOTS_OUT_REL);
  mkdirSync(dir, { recursive: true });
  const ignored = [path.join(projectDir, "screenshots"), dir].some((d) =>
    existsSync(path.join(d, ".gdignore")),
  );
  if (!ignored) writeFileSync(path.join(dir, ".gdignore"), "");
  return dir;
}

// Spawn the driver and settle on its exit (it quits itself) or the budget (killTree).
export function runShot({
  godotBin,
  projectDir,
  resolved,
  outPath,
  runId,
  timeoutMs = timeLimits().startMs,
  importTimeoutMs,
  spawnFn: spawnFnRaw = spawnSmokeChild,
  userDirFn = createIsolatedUserDir,
  statusFn = importCacheStatus,
}) {
  const { spawnFn, finalize } = withIsolatedUser(userDirFn, spawnFnRaw);
  const warm = statusFn(projectDir).stale
    ? warmupIfStale({ godotBin, projectDir, spawnFn, statusFn, timeoutMs: importTimeoutMs })
    : Promise.resolve(null);
  const capture = () =>
    new Promise((resolve) => {
      let child;
      try {
        child = spawnFn(godotBin, shotArgs({ projectDir, resolved, outPath, runId }));
      } catch (e) {
        return resolve({ status: "godot_missing", stderr: String(e) });
      }
      let stdout = "";
      let stderr = "";
      let done = false;
      const settle = (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ...r, stdoutTail: tailLines(stdout), stderr });
      };
      const timer = setTimeout(
        () => killTree(child).then(() => settle({ status: "timeout", timeoutMs })),
        timeoutMs + CAPTURE_DRAIN_GRACE_MS,
      );
      child.on("error", (e) => settle({ status: "godot_missing", stderr: String(e) }));
      child.stdout?.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr?.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("close", (code) => {
        const m = parseShotOutput(stdout, runId);
        if (m.error) return settle({ status: "error", error: m.error, info: m.info });
        if (m.saved && existsSync(m.saved))
          return settle({ status: "ok", pngPath: m.saved, info: m.info });
        settle({ status: code === 0 ? "no_marker" : "error", error: `godot exited ${code}` });
      });
    });
  return finalize(warm.then((fail) => fail ?? capture()));
}

// The project's commit and whether TRACKED files differ from it (untracked shots/outputs don't count).
export function projectRevision(projectDir) {
  const git = (args) =>
    spawnSync("git", ["-C", projectDir, ...args], { encoding: "utf8", windowsHide: true });
  const head = git(["rev-parse", "HEAD"]);
  if (head.status !== 0) return { commit: null, dirty: null };
  const st = git(["status", "--porcelain", "--untracked-files=no"]);
  return { commit: head.stdout.trim(), dirty: st.status === 0 ? st.stdout.trim() !== "" : null };
}

export function pngFacts(pngPath) {
  const buf = readFileSync(pngPath);
  const { width, height } = decodePng(buf);
  return { sha256: createHash("sha256").update(buf).digest("hex"), width, height };
}

export async function main(argv = process.argv.slice(2)) {
  const p = guardRunnerCli(argv, SHOT_CLI_SPEC);
  installCrashGuard("run-capture-shot");
  const repoRoot = repoRootFrom(import.meta.url);
  loadEnvInto(repoRoot); // GODOT_BIN from the harness .env (.env wins over OS env)
  const external = p.flags.project != null;
  const projectDir = external ? path.resolve(p.flags.project) : resolveGameRoot(repoRoot);
  const fail = (status, error, extra = {}) => {
    const r = { status, error, ...extra };
    r.outcome = runnerOutcome(r);
    console.log(JSON.stringify(r));
    process.exit(declareOutcome(r.outcome, status));
  };
  if (!p.flags.shot) return fail("error", `--shot <id> is required\n${SHOT_USAGE}`);
  if (!existsSync(path.join(projectDir, "project.godot")))
    return fail("error", `no project.godot in ${projectDir}`);
  const reg = loadGodotShots(projectDir);
  if (!reg.ok) return fail("shots_invalid", reg.errors.join("; "), { shotsPath: reg.path });
  const shot = reg.shots.find((s) => s.id === p.flags.shot);
  if (!shot) {
    const known = reg.shots.map((s) => s.id).join(", ") || "(none)";
    return fail("error", `no shot "${p.flags.shot}" in ${reg.path} — known: ${known}`);
  }
  const resolved = resolveShot(shot);
  const outPath = outPathFor(projectDir, resolved.id, p.flags.tag);
  const runId = randomBytes(6).toString("hex");
  ensureShotsDir(projectDir);
  const result = await runShot({
    godotBin: process.env.GODOT_BIN || "godot",
    projectDir,
    resolved,
    outPath,
    runId,
    timeoutMs: p.timeoutMs ?? timeLimits().startMs + resolved.simTimeMs * 4,
    importTimeoutMs: p.importTimeoutMs ?? undefined,
    userDirFn: captureUserDirFn(p.flags, process.env, readConfig(repoRoot)),
  });
  result.shot = resolved.id;
  if (result.status === "ok") {
    const pv = judgePngFile(result.pngPath);
    result.pixel = pv;
    if (!pv.ok)
      Object.assign(result, { status: pv.undecodable ? "unverified" : "blank", error: pv.reason });
  }
  if (result.status === "ok") {
    const png = pngFacts(result.pngPath);
    const { width, height } = resolved.viewport;
    // A scene that pins its own canvas renders a PNG != the window; only a clamped WINDOW is wrong.
    const win = result.info?.window ?? [];
    const windowOk = win[0] === width && win[1] === height;
    if ((png.width !== width || png.height !== height) && !windowOk)
      Object.assign(result, {
        status: "wrong-size",
        error: `png ${png.width}x${png.height} != ${width}x${height}`,
      });
    const sidecar = godotShotSidecar(resolved, {
      info: result.info ?? {},
      project: projectRevision(projectDir),
      png,
    });
    result.sidecarPath = `${result.pngPath}.json`;
    // A named shot poses its state (scene, camera, seeded RNG) and sends no input.
    sidecar.provenance = captureProvenance({
      origin: "engine-capture",
      input: "posed",
      inputFile: "shots.json",
      label: resolved.id,
      root: projectDir,
      pngPath: result.pngPath,
    });
    writeFileSync(result.sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`);
    result.shotHash = sidecar.shotHash;
    result.pngSha256 = png.sha256;
  }
  // Record only for the installed game (feature-verify.json lives at the harness repo root).
  if (result.status === "ok" && !external) {
    const record = stampFreshness(
      {
        pngPath: result.pngPath,
        label: resolved.id,
        scene: resolved.scene,
        pixel: result.pixel,
        shot: resolved.id,
      },
      { featureId: readFeatureId(repoRoot), root: repoRoot, pngPath: result.pngPath },
    );
    const w = writeVerifyRecord("capture", record, { root: repoRoot });
    if (!w.ok)
      console.error(`[run-capture-shot] WARNING: could not record the capture: ${w.error}`);
  }
  result.outcome = runnerOutcome(result);
  console.log(JSON.stringify(result));
  process.exit(
    result.outcome === "pass" ? EXIT.pass : declareOutcome(result.outcome, result.status),
  );
}
