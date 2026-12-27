// windows-release — the release build behind export-windows.mjs --release: the release template into an
// emptied folder, the file checks, the release rules, a .zip, and a start from the unpacked .zip.
//
// The rules are Android's at the export stage (release-policy.mjs), read off the game pack: package
// audit, placeholder art, feature checks, export smoke. The store rows (signed manifest, device tests)
// do not apply: there is no store here. What a rule finds is a warning: the .zip is made and kept. Only
// a build that Godot could not make leaves no .zip.
// A release build of Godot says nothing about some script errors (a method called on null), so the same
// project is built and started as a debug build afterwards.
// The .zip is the artifact: every record is filed under its sha256.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { exportGate } from "../build-verify.mjs";
import { productNameFor } from "../export-ios-preset.mjs";
import { runExport } from "../export-smoke.mjs";
import { buildLeakWarning } from "../teardown-leak-guard.mjs";
import { buildFindings, RANK } from "./build-findings.mjs";
import { godotSecrets } from "./godot-secrets.mjs";
import { makeProjectTempDir } from "./project-tmp.mjs";
import { recordBuilt } from "./smoke-record.mjs";
import {
  exportWindows,
  freshDir,
  startCheck,
  WINDOWS_OUT,
  windowsDebugSmoke,
} from "./windows-build.mjs";
import { setting, windowsGates } from "./windows-gates.mjs";
import { presetArch } from "./windows-preset.mjs";
import { unzipTo, zipFolder } from "./zip-file.mjs";

async function sha256Of(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}

/** The version players see: the preset's product version, else the project's. "" when neither is set. */
export const windowsVersion = (preset, projectGodotText) =>
  preset.options["application/product_version"] || setting(projectGodotText, "config/version");

/** Unpack the .zip into a temporary folder and start the game from there. */
async function startFromZip({ zip, exeName, ...o }) {
  const dir = makeProjectTempDir("pd-windows-zip-", { root: o.root });
  try {
    await unzipTo(zip, dir);
    return await startCheck({ dir, exeName, ...o });
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* a leftover temporary folder is harmless */
    }
  }
}

/**
 * The whole release build. { status: "pass" | "fail", reason, zip, sha256, start, findings }. `fail` = no
 * .zip could be made. `findings` = one line each, the most important first. `debugTemplate`
 * ({ ok, reason }) says if the debug template is there, which the check for script errors needs.
 */
export async function releaseWindows({
  godotBin,
  project,
  root,
  preset,
  track = "production",
  log = console.log,
  exportFn = runExport,
  gateFn = exportGate,
  leakFn = buildLeakWarning,
  secretsFn = godotSecrets,
  startOpts = {},
  debugTemplate = { ok: true },
}) {
  const projectGodotText = readFileSync(path.join(project, "project.godot"), "utf8");
  const arch = presetArch(preset);
  const name = productNameFor({ projectGodotText });
  const version = windowsVersion(preset, projectGodotText);
  const label = [name, version, "windows", arch]
    .filter(Boolean)
    .join("-")
    .replace(/[^\w.-]+/g, "-");
  const out = path.join(project, ...WINDOWS_OUT.split("/"));
  const dir = path.join(out, "release");
  const zipDir = path.join(out, "zip");
  const zip = path.join(zipDir, `${label}.zip`);
  const findings = buildFindings({ tag: "export-windows", warn: log });
  const failed = (reason) => {
    rmSync(zipDir, { recursive: true, force: true });
    return { status: "fail", reason, zip: null, findings: findings.list() };
  };

  const old = freshDir(zipDir); // an earlier .zip must not pass for this build
  if (!old.ok) return failed(old.reason);
  findings.add(RANK.ship, leakFn(root) ?? "");
  const secrets = secretsFn({
    root,
    project,
    preset: preset.name,
    platform: "windows",
    tag: "export-windows",
    exit: () => {},
  });
  const secret = "a password or key is inside. See the message above";
  const stopped = { status: "fail", reason: secret, zip: null };
  if (!secrets.before()) return { ...stopped, findings: findings.list() };
  const gate = await gateFn({
    repoRoot: root,
    project,
    preset: preset.name,
    distribution: true,
    track,
    godotBin,
    release: version || null,
    log,
  });

  const exeName = `${name}.exe`;
  const b = await exportWindows({
    godotBin,
    projectDir: project,
    preset,
    mode: "release",
    dir,
    exeName,
    exportFn,
  });
  // Without the program or its game pack there is nothing to pack. A missing library is a finding.
  if (b.unfinished) return { ...failed(b.reason), status: "unverifiable" };
  if (!b.ok && !b.files?.pack) return failed(b.reason);
  for (const p of b.files.problems) findings.add(RANK.broken, p);
  for (const n of b.files.notes) log(n);

  try {
    const packed = await zipFolder(dir, zip);
    // The unpacked program holds it too.
    if (!secrets.after(zip, [zip, dir])) return { ...stopped, findings: findings.list() };
    const sha256 = await sha256Of(zip);
    writeFileSync(`${zip}.sha256`, `${sha256}  ${path.basename(zip)}\n`);
    log(`packed ${packed.files.length} file(s): ${packed.files.join(", ")}`);
    // Before the rules: the policy's feature row reads the record this writes.
    for (const text of (await gate.post(zip)).failures)
      findings.add(RANK.broken, `feature check: ${text}`);
    const check = async (what, run) => {
      try {
        return await run();
      } catch (e) {
        findings.add(RANK.unchecked, `${what} could not be checked: ${e?.message ?? e}`);
      }
    };
    await check("the release rules", () => {
      const o = {
        zip,
        sha256,
        files: b.files,
        project,
        root,
        preset,
        projectGodotText,
        track,
        log,
      };
      for (const f of windowsGates(o).findings) findings.add(f.rank, f.text);
    });
    const start = await check("the start", () =>
      startFromZip({
        zip,
        exeName,
        arch,
        projectGodotText,
        logFile: path.join(out, "release-start.log"),
        root,
        ...startOpts,
      }),
    );
    if (start?.reason)
      findings.add(start.status === "fail" ? RANK.ship : RANK.unchecked, start.reason);
    const debug = debugTemplate.ok
      ? await check("script errors", () =>
          windowsDebugSmoke({
            godotBin,
            projectDir: project,
            preset,
            exportFn,
            startOpts: { root, ...startOpts },
          }),
        )
      : { ok: null, reason: `script errors were not checked: ${debugTemplate.reason}` };
    if (debug?.ok === false) findings.add(RANK.ship, `the debug build failed: ${debug.reason}`);
    else if (debug?.reason) findings.add(RANK.unchecked, debug.reason);
    secrets.done();
    if (start?.status !== "fail" && debug?.ok !== false)
      recordBuilt(root, "windows", "export-windows.mjs");
    return { status: "pass", zip, sha256, start, files: packed.files, findings: findings.list() };
  } catch (e) {
    return failed(String(e?.message ?? e));
  }
}

export const hasProject = (dir) => existsSync(path.join(dir, "project.godot"));
