// store-shot-provenance — is each gameplay screenshot in the fastlane tree an honest capture?
// `marketing-shots.mjs place` records, per placed file, the provenance of the capture it came from
// (capture-provenance.mjs: origin + input + revision) and the sha256 of the FINAL bytes it wrote.
// `store-deploy.mjs validate` / `bundle` then add one checklist item that WARNS when a gameplay slot
// holds a file with no record, bytes changed since place, a source whose bytes no longer match its
// capture, or an origin that is not gameplay (render, concept, motion-reference).
//
// Warn, never block, in this pass: older trees have no records, and hard enforcement is a later
// decision. The owner can always accept a file as it is (bound to its current bytes):
//
//   node .playdreams/scripts/store-shot-provenance.mjs accept <file> --reason "<why>" [--project <d>]
//   node .playdreams/scripts/store-shot-provenance.mjs show [--project <d>]
//
// The record lives in Dani's var tree, never beside the images: fastlane uploads what is in the
// screenshot folders.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NOT_GAMEPLAY, readSidecar, sha256File } from "./capture-provenance.mjs";

export const MANIFEST_REL = ".playdreams/var/dani/store-shot-provenance.json";
export const ACCEPT_CMD = (file) =>
  `node .playdreams/scripts/store-shot-provenance.mjs accept ${file} --reason "<why>"`;
const RECAPTURE =
  "re-run `marketing-shots.mjs capture` then `place` (engine captures carry provenance)";

const relKey = (project, file) => path.relative(project, file).replaceAll("\\", "/");

export function loadManifest(project) {
  try {
    const v = JSON.parse(readFileSync(path.join(project, MANIFEST_REL), "utf8"));
    return v && typeof v.files === "object" && v.files ? v : { version: 1, files: {} };
  } catch {
    return { version: 1, files: {} };
  }
}

function saveManifest(project, m) {
  const p = path.join(project, MANIFEST_REL);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(m, null, 2)}\n`);
}

/**
 * Record placed files: [{ dest, source, baked }] with absolute paths; `source` is the RAW staged
 * capture the placed bytes came from (a baked band's raw frame). Returns the entries written.
 */
export function recordPlacements(project, placements, { now = () => new Date() } = {}) {
  const m = loadManifest(project);
  const out = [];
  for (const { dest, source, baked = false } of placements) {
    const provenance = readSidecar(source)?.provenance ?? null;
    const entry = {
      sha256: sha256File(dest),
      source: relKey(project, source),
      baked,
      provenance,
      // Does the staged frame still hold the bytes that were captured? null = nothing to compare.
      sourceIntact: provenance?.sha256 ? sha256File(source) === provenance.sha256 : null,
      placedAt: now().toISOString(),
    };
    m.files[relKey(project, dest)] = entry;
    out.push(entry);
  }
  saveManifest(project, m);
  return out;
}

/** The owner's override for one file, bound to its current bytes. */
export function acceptFile(project, file, reason, { now = () => new Date() } = {}) {
  if (!String(reason ?? "").trim()) throw new Error("--reason is required");
  const abs = path.resolve(project, file);
  const sha = sha256File(abs);
  if (!sha) throw new Error(`no such file: ${abs}`);
  const m = loadManifest(project);
  const key = relKey(project, abs);
  m.files[key] = {
    ...(m.files[key] ?? {}),
    accepted: { reason, sha256: sha, at: now().toISOString() },
  };
  saveManifest(project, m);
  return m.files[key];
}

/** The problem with one placed file, or null when it is an honest, unchanged capture. */
export function fileProblem(entry, currentSha) {
  if (entry?.accepted && entry.accepted.sha256 === currentSha) return null;
  if (!entry || !entry.sha256)
    return "no provenance record (placed before provenance, or copied in by hand)";
  if (entry.sha256 !== currentSha) return "bytes changed after place";
  const p = entry.provenance;
  if (!p) return "its source capture has no provenance sidecar";
  if (NOT_GAMEPLAY.includes(p.origin)) return `origin is ${p.origin}, not gameplay`;
  if (p.origin === "unknown") return "origin unknown";
  if (entry.sourceIntact === false) return "the staged frame no longer matches the captured bytes";
  return null;
}

const isGameplaySlot = (a) => !a.inBinary && !!a.dir && !a.file;

/** The checklist item for store-deploy validate/bundle. Never blocks (required:false, status warn). */
export function shotProvenanceItem({ spec, present, project }) {
  const m = loadManifest(project);
  const problems = [];
  let checked = 0;
  for (const a of (spec.assets ?? []).filter(isGameplaySlot)) {
    for (const f of present?.assets?.[a.key] ?? []) {
      if (!f?.path) continue;
      checked += 1;
      const key = relKey(project, f.path);
      const why = fileProblem(m.files[key], sha256File(f.path));
      if (why) problems.push({ slot: a.key, file: key, problem: why, override: ACCEPT_CMD(key) });
    }
  }
  return {
    key: "shotProvenance",
    kind: "provenance",
    required: false,
    verify: false,
    status: problems.length ? "warn" : "ok",
    detail: problems.length
      ? `${problems.length} of ${checked} gameplay screenshot(s) lack honest capture provenance — fix: ${RECAPTURE}; owner override per file: ${ACCEPT_CMD("<file>")}. Warning only for now.`
      : `${checked} gameplay screenshot(s), all engine/device captures with unchanged bytes`,
    problems,
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
  const project = path.resolve(flag("project") ?? process.cwd());
  try {
    if (argv[0] === "accept" && argv[1] && !argv[1].startsWith("--"))
      console.log(JSON.stringify(acceptFile(project, argv[1], flag("reason")), null, 2));
    else if (argv[0] === "show") console.log(JSON.stringify(loadManifest(project), null, 2));
    else {
      console.error(
        'usage: store-shot-provenance.mjs accept <file> --reason "<why>" | show [--project <d>]',
      );
      process.exit(2); // usage: an imperative CLI, not a gate
    }
  } catch (e) {
    console.error(`[store-shot-provenance] ${e.message}`);
    process.exit(2);
  }
}
