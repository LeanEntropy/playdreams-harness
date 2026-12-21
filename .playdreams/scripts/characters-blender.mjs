// Character Studio local Blender jobs on blender-run.mjs (runBlenderAsync): the host's blenderRun
// capability (studio-plugins/characters/server/host-contract.mjs). The same input and output checks
// as the package's Windows runner, without its AppContainer: every input is validated before
// launch, each job gets a fresh stage directory under `stageRoot` (removed after), the script runs
// from its pinned place in the package (studio-plugins/characters/blender/<name>.py, checked
// against plugin.json's sha256 pin) and reads and writes only that stage. Worker diagnostics never
// reach the caller: a failed run throws a generic BLENDER_EXIT error (reason kept as `cause`).
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBlenderAsync } from "./blender-run.mjs";

const PACKAGE = fileURLToPath(new URL("../studio-plugins/characters/", import.meta.url));
const MB = 1024 * 1024;
const BAKE_OUTPUT = 33554432; // two 2048x2048 RGBA planes
const STAGE_RE = /^job-[a-f0-9]{32}$/;

// name -> the script, its sibling modules, and the one result file it writes into the stage.
export const JOB_SCRIPTS = Object.freeze({
  bake_tint: { script: "bake_tint.py", out: "result.bin" },
  edit_rig: { script: "edit_rig.py", out: "result.glb" },
  export_fbx: { script: "export_fbx.py", out: "result.fbx" },
  render: { script: "render.py", out: "result.png" },
  split_parts: { script: "split_parts.py", modules: ["face_identity.py"], out: "result.glb" },
});

const isGlb = (b) =>
  Buffer.isBuffer(b) &&
  b.length >= 4 &&
  b.length <= 32 * MB &&
  b.toString("ascii", 0, 4) === "glTF";
const isParams = (b) => Buffer.isBuffer(b) && b.length > 0 && b.length <= 16 * MB;

/** Validate one request; → the stage files to write. Throws the package's error messages. */
function stageFiles(name, { jpeg, params, glb }) {
  if (name === "edit_rig" || name === "split_parts") {
    if (!isParams(params))
      throw Error(name === "edit_rig" ? "Invalid rig request" : "Invalid split request");
    if (!isGlb(glb)) throw Error("Invalid GLB request");
    return { "model.glb": glb, [name === "edit_rig" ? "edit.json" : "parts.json"]: params };
  }
  if (name === "render" || name === "export_fbx") {
    if (!isGlb(glb))
      throw Error(name === "export_fbx" ? "Invalid FBX request" : "Invalid GLB request");
    return { "model.glb": glb };
  }
  if (
    name !== "bake_tint" ||
    !Buffer.isBuffer(jpeg) ||
    !jpeg.length ||
    jpeg.length > 16 * MB ||
    !Buffer.isBuffer(params) ||
    params.length !== 524291
  )
    throw Error("Invalid bake request");
  return { "atlas.jpg": jpeg, "tint.bin": params };
}

function pinnedScript(file) {
  const path = join(PACKAGE, "blender", file);
  const pins = JSON.parse(readFileSync(join(PACKAGE, "plugin.json"), "utf8")).sha256 ?? {};
  const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (pins[`blender/${file}`] !== sha) throw Error("Worker changed");
  return path;
}

function checkOutput(file, name) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  const bad =
    !stat?.isFile() ||
    stat.nlink !== 1 ||
    (name === "bake_tint" ? stat.size !== BAKE_OUTPUT : stat.size < 27 || stat.size > 64 * MB);
  if (bad) throw Error("Invalid worker output");
  return readFileSync(file);
}

/** Remove stale job stages a crashed host left (only `job-<32 hex>` directories). */
export function recoverStages(stageRoot) {
  if (!isAbsolute(stageRoot ?? "")) throw Error("Absolute stage root required");
  mkdirSync(stageRoot, { recursive: true });
  for (const entry of readdirSync(stageRoot, { withFileTypes: true }))
    if (entry.isDirectory() && STAGE_RE.test(entry.name))
      rmSync(join(stageRoot, entry.name), { recursive: true, force: true, maxRetries: 3 });
  return stageRoot;
}

/** → blenderRun(name, inputs, { signal }) → Promise<Buffer>. One job at a time per runner. */
export function characterBlenderRunner({ bin, stageRoot, run = runBlenderAsync }) {
  let busy = false;
  return async function blenderRun(name, inputs = {}, options = {}) {
    const signal = options?.signal ?? inputs?.signal;
    const job = Object.hasOwn(JOB_SCRIPTS, name) ? JOB_SCRIPTS[name] : null;
    const files = stageFiles(job ? name : "", inputs ?? {});
    signal?.throwIfAborted();
    if (typeof bin !== "string" || !isAbsolute(bin)) throw Error("Absolute Blender path required");
    if (!isAbsolute(stageRoot ?? "")) throw Error("Absolute stage root required");
    if (busy) throw Error("Worker busy");
    busy = true;
    const stage = join(stageRoot, `job-${randomUUID().replaceAll("-", "")}`);
    try {
      const script = pinnedScript(job.script);
      for (const m of job.modules ?? []) pinnedScript(m);
      mkdirSync(stage, { recursive: true });
      for (const [file, bytes] of Object.entries(files))
        writeFileSync(join(stage, file), bytes, { flag: "wx" });
      signal?.throwIfAborted();
      const r = await run({ bin, script, args: [stage], signal });
      signal?.throwIfAborted();
      if (!r?.ok || r.result?.out !== job.out)
        throw Object.assign(Error("Blender exited"), { code: "BLENDER_EXIT", cause: r?.reason });
      const out = checkOutput(join(stage, job.out), name);
      signal?.throwIfAborted();
      return out;
    } finally {
      try {
        rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
      } finally {
        busy = false;
      }
    }
  };
}
