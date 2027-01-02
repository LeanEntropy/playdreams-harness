#!/usr/bin/env node
// jen-character-sheet — per-character identity sheets (.playdreams/var/jen/character-sheet-<name>.json)
// and the rule that makes identity hold: regenerate from the APPROVED baseline, never from the last
// attempt. Every image is sha256-pinned when recorded; the baseline carries a monotonically rising
// `revision`, and each view pins the parent baseline sha256 + revision it was derived from. Replacing
// the baseline keeps the old views as history marked `stale` (A -> B -> A never revives them: the
// revision differs); only re-recording a view clears it. enforceCharacterBaseline() — called by
// jen-generate-cli.mjs --character — refuses any character reference that is not the pinned baseline
// or a current view (stale views and legacy views with no recorded ancestry are refused).
//   node .playdreams/scripts/jen-character-sheet.mjs validate [--name hero]
//   node .playdreams/scripts/jen-character-sheet.mjs baseline --name hero --image art/hero/base.png --brief "..."
//   node .playdreams/scripts/jen-character-sheet.mjs view --name hero --view front --image art/hero/front.png
//   node .playdreams/scripts/jen-character-sheet.mjs reject --name hero --image art/hero/try-3.png --reason "..."
// Identity lifecycle from scenario-labs/skills skills/scenario-consistency and scenario-identity-library (MIT, (c) 2026 Scenario).
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicWrite } from "./memory-write.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";
import { validateNode } from "./vfx-validate.mjs";

export const SHEET_DIR = ".playdreams/var/jen";
const SHEET_RE = /^character-sheet-([a-z0-9][a-z0-9-]*)\.json$/;
const SCHEMA = JSON.parse(
  nodeFs.readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "ui-schemas",
      "character-sheet-schema.json",
    ),
    "utf8",
  ),
);
export const sheetPath = (name, root = ".") =>
  join(root, SHEET_DIR, `character-sheet-${name}.json`);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const revisionOf = (baseline) => (baseline ? (baseline.revision ?? 1) : 0);
const reRecord = (name, v) =>
  `re-record it from the current baseline (jen-character-sheet.mjs view --name ${name} --view ${v.name} --image ${v.path})`;
const same = (a, b, platform) =>
  platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

function load(name, root, fsLike) {
  const p = sheetPath(name, root);
  if (!fsLike.existsSync(p)) return null;
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch (e) {
    throw new Error(
      `${p} is not valid JSON (${e.message}): restore it from git, or re-record the baseline and views`,
    );
  }
}

// Atomic (sibling temp + rename) so a crash never leaves a truncated sheet. Not locked: baseline
// replacement is human-paced, so two concurrent writers can still lose one update.
function save(sheet, root, fsLike) {
  atomicWrite(sheetPath(sheet.name, root), `${JSON.stringify(sheet, null, 2)}\n`, { fsLike });
  return sheet;
}

function pin(image, root, fsLike, now) {
  const abs = resolve(root, image);
  if (!fsLike.existsSync(abs)) throw new Error(`image not found: ${image}`);
  return { path: image, sha256: sha256(fsLike.readFileSync(abs)), approvedAt: now() };
}

// Why a current (non-stale) view cannot be trusted against the current baseline, or null.
function ancestryError(sheet, v) {
  if (v.parentSha256 === undefined || v.parentRevision === undefined)
    return `view ${v.name}: ${v.path} has no recorded baseline ancestry (legacy entry, unproven): ${reRecord(sheet.name, v)}`;
  const rev = revisionOf(sheet.baseline);
  if (v.parentRevision !== rev || v.parentSha256 !== sheet.baseline?.sha256)
    return `view ${v.name}: ${v.path} was derived from baseline revision ${v.parentRevision}, but the current baseline is revision ${rev}: ${reRecord(sheet.name, v)}`;
  return null;
}

export function checkSheet(sheet, { root = ".", fsLike = nodeFs, schema = SCHEMA } = {}) {
  const errors = validateNode(sheet, schema, schema, "", []);
  if (errors.length) return errors;
  if (sheet.status === "approved" && !sheet.baseline)
    errors.push("status is approved but no baseline is recorded");
  // Stale views are history: never usable, so their bytes are no longer checked.
  const current = (sheet.views ?? []).filter((v) => !v.stale);
  const images = [["baseline", sheet.baseline], ...current.map((v) => [`view ${v.name}`, v])];
  const rejected = new Set((sheet.rejected ?? []).map((r) => resolve(root, r.path)));
  for (const [label, img] of images) {
    if (!img) continue;
    const abs = resolve(root, img.path);
    if (!fsLike.existsSync(abs)) errors.push(`${label}: ${img.path} is missing`);
    else if (sha256(fsLike.readFileSync(abs)) !== img.sha256)
      errors.push(
        `${label}: ${img.path} changed since approval (sha256 mismatch): re-approve it or restore it`,
      );
    if (rejected.has(abs)) errors.push(`${label}: ${img.path} is also listed as rejected`);
  }
  for (const v of current) {
    const why = ancestryError(sheet, v);
    if (why) errors.push(why);
  }
  return errors;
}

export function recordBaseline({
  name,
  image,
  brief,
  root = ".",
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
}) {
  const prev = load(name, root, fsLike) ?? { schemaVersion: 1, name, views: [], rejected: [] };
  const pinned = pin(image, root, fsLike, now);
  const oldRev = revisionOf(prev.baseline);
  // Same bytes as the current baseline: same revision, views stay current. Anything else is a new
  // revision, and every view derived so far becomes stale history until it is re-recorded.
  const unchanged = prev.baseline?.sha256 === pinned.sha256;
  const revision = unchanged ? oldRev : oldRev + 1;
  const sheet = {
    ...prev,
    status: "approved",
    brief: brief ?? prev.brief,
    baseline: { ...pinned, revision },
  };
  if (!unchanged && prev.views)
    sheet.views = prev.views.map((v) =>
      v.stale ? v : { ...v, stale: true, supersededByRevision: revision },
    );
  const errors = checkSheet(sheet, { root, fsLike });
  if (errors.length) throw new Error(errors.join("; "));
  return save(sheet, root, fsLike);
}

export function recordView({
  name,
  view,
  image,
  root = ".",
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
}) {
  const sheet = load(name, root, fsLike);
  if (!sheet?.baseline) throw new Error(`record the approved baseline for ${name} first`);
  const parentRevision = revisionOf(sheet.baseline);
  sheet.baseline = { ...sheet.baseline, revision: parentRevision }; // backfills a legacy baseline
  const entry = {
    name: view,
    ...pin(image, root, fsLike, now),
    derivedFrom: "baseline",
    parentSha256: sheet.baseline.sha256,
    parentRevision,
  };
  // Re-recording replaces the current entry of that name; stale entries stay as history.
  sheet.views = [...(sheet.views ?? []).filter((v) => v.stale || v.name !== view), entry];
  return save(sheet, root, fsLike);
}

export function recordRejected({
  name,
  image,
  reason,
  root = ".",
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
}) {
  const sheet = load(name, root, fsLike);
  if (!sheet) throw new Error(`no character sheet for ${name}`);
  sheet.rejected = [...(sheet.rejected ?? []), { path: image, reason, date: now().slice(0, 10) }];
  return save(sheet, root, fsLike);
}

export function enforceCharacterBaseline(
  items,
  { root = ".", fsLike = nodeFs, platform = process.platform } = {},
) {
  return items.map((item) => {
    if (!item.character) return item;
    const name = item.character;
    const sheet = load(name, root, fsLike);
    if (!sheet)
      throw new Error(
        `no character sheet for ${name}: record the approved baseline first (jen-character-sheet.mjs baseline --name ${name} ...)`,
      );
    const errors = checkSheet(sheet, { root, fsLike });
    if (errors.length || sheet.status !== "approved")
      throw new Error(
        `character sheet ${name} is not usable: ${errors.join("; ") || "status is not approved"}`,
      );
    const views = sheet.views ?? [];
    const allowed = [sheet.baseline, ...views.filter((v) => !v.stale)].map((i) =>
      resolve(root, i.path),
    );
    const stale = views.filter((v) => v.stale);
    const rejected = (sheet.rejected ?? []).map((r) => resolve(root, r.path));
    const refs = item.refs ?? [];
    for (const r of refs.filter((x) => x.role === "character")) {
      const abs = resolve(root, r.path);
      if (allowed.some((a) => same(a, abs, platform))) continue;
      const old = stale.find((v) => same(resolve(root, v.path), abs, platform));
      if (old)
        throw new Error(
          `${r.path} is a stale view of ${name}: derived from baseline revision ${old.parentRevision ?? "unknown (legacy)"}, but the current baseline is revision ${revisionOf(sheet.baseline)} (${sheet.baseline.path}): ${reRecord(name, old)}`,
        );
      const why = rejected.some((a) => same(a, abs, platform))
        ? "a rejected attempt"
        : "not the approved baseline or an approved view";
      throw new Error(
        `${r.path} is ${why} of ${name}: regenerate from the approved baseline (${sheet.baseline.path}), never from the last attempt`,
      );
    }
    if (refs.some((x) => x.role === "character")) return item;
    return {
      ...item,
      refs: [{ role: "character", path: resolve(root, sheet.baseline.path) }, ...refs],
    };
  });
}

function main(argv) {
  const TOOL = "jen-character-sheet";
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const [cmd] = argv;
  const name = flag("--name");
  try {
    if (cmd === "baseline")
      recordBaseline({ name, image: flag("--image"), brief: flag("--brief") });
    else if (cmd === "view") recordView({ name, view: flag("--view"), image: flag("--image") });
    else if (cmd === "reject")
      recordRejected({ name, image: flag("--image"), reason: flag("--reason") });
    else if (cmd !== "validate")
      throw new Error("usage: validate | baseline | view | reject (see header)");
  } catch (e) {
    return report(TOOL, verdict({ status: "fail", unit: "sheet(s)", reason: e.message }));
  }
  const dir = join(".", SHEET_DIR);
  const names = name
    ? [name]
    : (nodeFs.existsSync(dir) ? nodeFs.readdirSync(dir) : []).flatMap(
        (f) => SHEET_RE.exec(f)?.[1] ?? [],
      );
  if (!names.length)
    return report(
      TOOL,
      unverifiable("no character sheets in this project", { of: 0, unit: "sheet(s)" }),
    );
  const failures = [];
  for (const n of names) {
    let sheet;
    try {
      sheet = load(n, ".", nodeFs);
    } catch (e) {
      failures.push(`${n}: ${e.message}`);
      continue;
    }
    if (!sheet) return report(TOOL, absent(`no character sheet for ${n}`, { unit: "sheet(s)" }));
    for (const e of checkSheet(sheet)) failures.push(`${n}: ${e}`);
  }
  const k = names.length;
  return report(
    TOOL,
    failures.length
      ? verdict({
          status: "fail",
          checked: k,
          of: k,
          unit: "sheet(s)",
          reason: failures.join("; "),
        })
      : verdict({ status: "pass", checked: k, of: k, unit: "sheet(s)" }),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
