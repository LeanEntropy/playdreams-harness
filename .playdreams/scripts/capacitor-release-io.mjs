// The Capacitor branch of the Android release gates (Tier 0 manifest, Tier 0.5 package audit). Both
// gates derive what to require from `project.godot`, which a JS game does not have. Its AAB is graded
// from its own contents, by the rules every release build passes (lib/release-app.mjs) plus the
// manifest checks that all engines share. release.json says which app ID and version to expect; the
// verdict.json beside a build says which web build and version code went into it.
//
// The records have the shape of the Unity branch's, stamped `engine: "capacitor"`.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { auditBillingDex } from "./android-billing-detect.mjs";
import { BUNDLETOOL_VERSION, dumpManifest } from "./bundletool.mjs";
import { RANK, rowFindings } from "./lib/build-findings.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { loadRelease, RELEASE_FILE } from "./lib/js-release-config.mjs";
import { verifyReleaseApp } from "./lib/release-app.mjs";
import { releaseSecrets } from "./lib/release-scan.mjs";
import { appSecrets } from "./lib/web-secrets.mjs";
import { GATE_RECORD_SCHEMA, sha256File } from "./release-verify-core.mjs";
import { appendMerged, clean } from "./release-verify-writer.mjs";
import { readBaseDex } from "./unity-release-io.mjs";
import { EXIT, MARK } from "./verdict.mjs";
import { manifestChecks, manifestIdentity, readAabAbis } from "./verify-manifest.mjs";

const MANIFEST_ROWS = new Set([
  "app-id",
  "target",
  "game",
  "version-name",
  "version-code",
  "no-debugging",
  "web-access",
]);

/** Is `dir` the mobile/ folder of a JS game's release? */
export const isCapacitorProject = (dir, existsFn = existsSync) =>
  Boolean(dir) &&
  existsFn(join(dir, "capacitor.config.json")) &&
  existsFn(join(dir, "..", RELEASE_FILE));

/** Where that folder lies: <root>/<dir>/<id>/mobile. */
export function capacitorHome(project) {
  const home = resolve(project, "..");
  return { home, id: basename(home), dir: basename(dirname(home)), root: resolve(home, "../..") };
}

// What the build wrote down about itself, if this is still the file it wrote it about.
function keptWith(aab) {
  try {
    const kept = JSON.parse(readFileSync(join(dirname(aab), "verdict.json"), "utf8"));
    return kept.sha256 === sha256File(aab) ? kept : {};
  } catch {
    return {};
  }
}

const worst = (states) =>
  states.includes("fail") ? "fail" : states.includes("unverifiable") ? "unverifiable" : "pass";
const hard = (rows) => rows.filter((r) => !r.optional);

/** Grade an AAB. → { manifest, audit }, each { status, ok, rows, checked, projectChecked, ... } */
export async function gradeCapacitorAab(aab, project, { dump = dumpManifest, run } = {}) {
  const { id, dir, root } = capacitorHome(project);
  const { config } = loadRelease(root, id, { dir });
  const found = resolveEnv({ root, warn: () => {} });
  const kept = keptWith(aab);
  const dumped = await dump(aab, { env: found.env });
  const app = await verifyReleaseApp({
    file: aab,
    appId: config.mobile?.appId,
    version: config.version,
    code: kept.versionCode,
    files: kept.files,
    env: found.env,
    secrets: releaseSecrets(found),
    dump: async () => dumped,
    ...(run ? { run } : {}),
  });
  const rows = app.rows.filter((r) => MANIFEST_ROWS.has(r.id));
  let identity = {};
  const { dexFiles } = readBaseDex(aab);
  if (dumped.ok) {
    const abis = readAabAbis(aab);
    const shared = manifestChecks(dumped.xml, {
      engine: "capacitor",
      requireBilling: auditBillingDex(dexFiles).ok,
      expectedPackage: config.mobile?.appId,
      abis: abis?.length ? abis : null, // a game without native code runs on every processor
    });
    for (const c of shared.checks.filter((x) => !x.skipped))
      rows.push({ id: c.name, status: c.ok ? "pass" : "fail", text: `${c.name}: ${c.evidence}` });
    const digest = createHash("sha256").update(dumped.xml).digest("hex");
    identity = { ...manifestIdentity(dumped.xml), manifestDigest: `sha256:${digest}` };
  }
  if (!dexFiles)
    rows.push({ id: "billing", status: "unverifiable", text: "the app's code cannot be read" });
  const grade = (list, projectChecked) => {
    const status = list.length ? worst(hard(list).map((r) => r.status)) : "unverifiable";
    const checked = list.filter((r) => r.status !== "unverifiable").length;
    return { status, ok: status === "pass", rows: list, checked, projectChecked };
  };
  return {
    // From the project: app ID, version, and whether its code needs the billing permission.
    manifest: { ...grade(rows, 3), ...identity },
    // A password or key inside is asked about at the upload by a rule of its own (secretsInApp).
    audit: {
      ...grade(
        app.rows
          .filter((r) => !MANIFEST_ROWS.has(r.id))
          .map((r) => (r.secret ? { ...r, optional: true } : r)),
        kept.files?.length ?? 0,
      ),
      secretsInApp: appSecrets({ root, project, file: aab, result: found }),
    },
  };
}

const common = (f) => ({
  engine: "capacitor",
  platform: "android",
  artifactKind: "aab",
  artifactPath: f.artifactPath,
  fileSize: f.fileSize,
  mtime: f.mtime,
  toolVersions: { bundletool: BUNDLETOOL_VERSION },
});
const stamp = { engine: "capacitor", schema: GATE_RECORD_SCHEMA };

export function recordCapacitorManifest(f, g, opts = {}) {
  const { ok, checked, projectChecked, packageName, versionCode, manifestDigest } = g;
  const manifestGate = clean({ ok, checked, projectChecked, ...stamp });
  const patch = { ...common(f), packageName, versionCode, manifestDigest, manifestGate };
  return appendMerged(f.artifactHash, clean(patch), opts);
}

export function recordCapacitorAudit(f, g, opts = {}) {
  const { ok, checked, projectChecked, secretsInApp } = g;
  const missing = hard(g.rows)
    .filter((r) => r.status !== "pass")
    .map((r) => `${r.id}:${r.text}`);
  const packageAudit = { ok, missing, checked, projectChecked, ...stamp };
  return appendMerged(f.artifactHash, clean({ ...common(f), packageAudit, secretsInApp }), opts);
}

const print = (what, g, log) => {
  for (const r of g.rows) log(`  ${MARK[r.status]} ${r.text}`);
  log(`${what}: ${g.status.toUpperCase()} (${g.checked} of ${g.rows.length} checks made)`);
};

/** runReleaseGates' branch: grade, print and record. → { manifestBlock, auditBlock, findings } */
export async function capacitorGates(out, project, o) {
  const { log, verifyManifest, common: facts, artifactHash, recordOpts } = o;
  const { manifest, audit } = await o.capacitorGradeFn(out, project);
  const f = { ...facts, artifactHash };
  if (verifyManifest) print("manifest gate", manifest, log);
  else log("WARNING: the manifest gate was skipped. A store upload still needs it");
  recordCapacitorManifest(f, verifyManifest ? manifest : { ok: false }, recordOpts);
  print("package audit", audit, log);
  recordCapacitorAudit(f, audit, recordOpts);
  const failed = (g) => hard(g.rows).filter((r) => r.status !== "pass");
  const lines = [...(verifyManifest ? failed(manifest) : []), ...failed(audit)];
  const findings = ["fail", "unverifiable"].flatMap((status) =>
    rowFindings(
      status === "fail" ? RANK.ship : RANK.unchecked,
      lines.filter((r) => r.status === status).map((r) => r.text),
    ),
  );
  return { manifestBlock: verifyManifest && !manifest.ok, auditBlock: !audit.ok, findings };
}

/** The `verify-manifest.mjs` and `audit-package.mjs` command lines for a JS game. → exit code */
export async function runCapacitorCli(
  gate,
  { aab, project, json = false, record = true },
  { grade = gradeCapacitorAab, log = console.log, recordOpts = {} } = {},
) {
  const g = (await grade(aab, project))[gate];
  if (json) log(JSON.stringify(g, null, 2));
  else print(gate === "manifest" ? "manifest gate" : "package audit", g, log);
  // Something that could not be checked must not replace an earlier real answer.
  if (record && g.status !== "unverifiable") {
    const st = statSync(aab);
    const facts = { artifactPath: aab, fileSize: st.size, mtime: st.mtime.toISOString() };
    const write = gate === "manifest" ? recordCapacitorManifest : recordCapacitorAudit;
    const root = capacitorHome(project).root;
    write({ ...facts, artifactHash: sha256File(aab) }, g, { root, ...recordOpts });
  }
  return EXIT[g.status];
}
