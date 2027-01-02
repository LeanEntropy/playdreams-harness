// windows-gates — the release rules for a Windows .zip, read off its game pack: package audit, placeholder
// art, then the one release policy (release-policy.mjs) at its export stage.
import { readFileSync, statSync } from "node:fs";
import { readArtifactManifest } from "../asset-manifest.mjs";
import {
  auditContents,
  auditForbidden,
  deriveExpected,
  readForbiddenRoots,
} from "../audit-package.mjs";
import {
  entriesHaveSuffix,
  parseUidCache,
  resolveUidTargets,
  scriptCandidates,
} from "../audit-package-detect.mjs";
import { readGdextensions } from "../audit-package-io.mjs";
import { godotGlobMatches, splitExcludeFilter } from "../lint-export-presets.mjs";
import { normalizeTrackClass, placeholderVerdict } from "../placeholder-verify.mjs";
import { evaluateReleasePolicy } from "../release-policy.mjs";
import {
  latestRecordFor,
  overrideValid,
  readRecords,
  recordPackageAudit,
  recordPlaceholderGate,
} from "../release-verify-record.mjs";
import { artFinding, policyFindings, RANK, rowFindings } from "./build-findings.mjs";
import { ALLOWED, howToAllow } from "./newer-pack.mjs";

/** A quoted value from project.godot, or "". */
export const setting = (text, key) =>
  new RegExp(`^\\s*${key.replaceAll("/", "\\/")}\\s*=\\s*"([^"]*)"`, "m").exec(text)?.[1] ?? "";

/**
 * What the pack must hold and must not hold, from the project: the main scene, autoloads, GDExtension
 * files, and none of release.forbiddenPackagePaths. An encrypted pack can't be read, so it does not pass.
 */
export function auditWindowsPack({ files, project, preset, projectGodotText, forbiddenRoots }) {
  if (!files.paths)
    return {
      ok: false,
      missing: ["the pack's file list can't be read"],
      warnings: [],
      checked: 0,
      projectChecked: 0,
    };
  const excludes = splitExcludeFilter(`"${preset.keys.exclude_filter ?? ""}"`);
  const gdextensions = readGdextensions(project).filter(
    (g) => !excludes.some((x) => godotGlobMatches(x, g.relPath)),
  );
  const uidBytes = files.bytes(".godot/uid_cache.bin");
  const uidMap = uidBytes ? parseUidCache(uidBytes) : null;
  const expected = deriveExpected({ projectGodotText, gdextensions, uidMap });
  expected.pluginSo = []; // Android libraries; the Windows ones were checked beside the program
  const core = auditContents(expected, files.paths);
  const missing = core.missing.map((m) => `${m.type}:${m.item}`);

  let main = setting(projectGodotText, "run/main_scene");
  if (main.startsWith("uid://"))
    main = resolveUidTargets([{ name: "main", uid: main }], uidMap).resolved[0]?.relPath ?? "";
  let mainChecked = 0;
  if (main) {
    mainChecked = 1;
    const rel = main.replace(/^res:\/\//, "");
    if (!entriesHaveSuffix(scriptCandidates(rel), files.paths)) missing.push(`main-scene:${rel}`);
  }
  const forb = auditForbidden(
    forbiddenRoots,
    files.paths.map((p) => `assets/${p}`),
    {
      excludePatterns: excludes,
    },
  );
  missing.push(...forb.forbidden.map((f) => `forbidden:${f.item}`));
  const projectChecked = core.checked + mainChecked + files.dlls.length;
  return {
    ok: missing.length === 0,
    missing,
    warnings: forb.warnings.map((w) => w.detail),
    checked: projectChecked + forb.checked,
    projectChecked,
  };
}

/** The packed art, read from the pack itself, or null when it can't be read (the art check then says so). */
function packManifest({ file, base }) {
  const readFileFn = () => readFileSync(file).subarray(base);
  try {
    return readArtifactManifest(file, { readFileFn });
  } catch {
    return null;
  }
}

/**
 * File both verdicts under the .zip's hash, then ask the one release policy. { pass, findings, policy }.
 * A finding never stops the build. A pack too new to read gives one finding for both checks that read
 * it, or none when the user allowed this .zip as it is.
 */
export function windowsGates(o) {
  const { zip, sha256, files, root, track, log } = o;
  const st = statSync(zip);
  const artifactHash = `sha256:${sha256}`;
  const recordOpts = { root };
  const common = {
    artifactHash,
    platform: "windows",
    artifactKind: "zip",
    artifactPath: zip,
    fileSize: st.size,
    mtime: st.mtime.toISOString(),
  };
  const audit = auditWindowsPack({ ...o, forbiddenRoots: readForbiddenRoots(root) });
  log(
    `package audit: ${audit.checked} item(s) checked, ${audit.ok ? "PASS" : files.newerPack ? "NOT CHECKED" : "FAIL"}`,
  );
  for (const w of audit.warnings) log(`  ${w}`);
  recordPackageAudit({ ...common, ...audit }, recordOpts);

  const trackClass = normalizeTrackClass(track);
  const v = placeholderVerdict({
    manifest: packManifest(files.pack),
    artifactPath: files.pack.file,
    projectRoot: root,
    trackClass,
    recordRef: { root, file: zip, hash: artifactHash },
  });
  if (v.ok) log(v.reason);
  for (const it of (v.items ?? []).slice(0, 10))
    log(`  ${it.reason}: ${it.path ?? it.sourcePath ?? it.detail ?? "?"}`);
  const blocking = (v.items ?? []).map(({ digest, path: p, reason }) => ({
    digest,
    path: p,
    reason,
  }));
  const { ok, binding, counts } = v;
  recordPlaceholderGate(
    { ...common, ok, binding, evaluatedTrack: trackClass, counts, blocking },
    recordOpts,
  );

  const record = latestRecordFor(readRecords(root), artifactHash);
  const policy = evaluateReleasePolicy({
    record,
    trackClass,
    stage: "export",
    overrideOk: overrideValid(record?.override, { record, store: "windows", track }),
    root,
  });
  for (const w of policy.warnings) log(`WARNING: ${w}`);
  const findings = policyFindings(policy, ["packageAudit", "placeholderGate", "featureVerify"]);
  const feature = policy.missing.find((m) => m.id === "featureVerify" && m.status);
  if (feature) findings.push(...policyFindings({ missing: [feature] }));
  if (files.newerPack) {
    const allowed = v.allowedByUser;
    if (allowed) log(`the pack's content was ${ALLOWED} ("${allowed.reason}")`);
    else {
      const text = `the pack's content was not checked: ${files.newerPack}. ${howToAllow(zip)}`;
      findings.push({ rank: RANK.unchecked, text });
    }
  } else {
    findings.push(...rowFindings(RANK.broken, audit.missing));
    if (!ok) findings.push(artFinding(v));
  }
  return { pass: findings.length === 0, findings, policy };
}
