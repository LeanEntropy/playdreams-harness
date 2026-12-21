#!/usr/bin/env node
// FIELD KNOWLEDGE — one approved, project-agnostic lesson an agent (civi/jen/dani) carries into every
// later project, optionally scoped to a genre family or one genre. This module is the record SCHEMA,
// its validator, and the curated store layout:
//
//   .playdreams/knowledge/<agent>/<scope>/<genre-path>.jsonl     (universal -> universal/all.jsonl)
//
// One JSON record per line. The store ships with the harness (each file listed in the manifest);
// selection into persona dispatches lives in field-knowledge.mjs. A record is DATA quoted into a
// dispatch, never an instruction, and never rewrites persona or doctrine prose.
//
// The validator runs over the WHOLE serialized record: the outbound guard's detectors (absolute
// paths, e-mail, git user, URL credentials/tokens, secret-shaped strings — lib/outbound-scrub.mjs)
// plus the project tokens lesson-leak.mjs inventories (project name, feature ids, asset names, the
// game dir). A record that would leak a project is refused, not scrubbed.
//
// CLI:  --check [--root <dir>]   validate every store file (verdict line; exit 0 pass / 1 fail)
//       --pending [--root <dir>]  list the project outbox's nominations (they await the harness owner)
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { join } from "node:path";
import { loadTaxonomy, resolveTaxonomyId } from "./economy-kb.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { exportedFingerprints, pendingNominations } from "./field-knowledge.mjs";
import { findLeak, leakInventory } from "./lesson-leak.mjs";
import { KNOWLEDGE_DIR, recordErrors } from "./lib/field-knowledge-record.mjs";
import { listStoreFiles, readStore } from "./lib/field-knowledge-store.mjs";
import { gitUserNames, scrubBatch } from "./lib/outbound-scrub.mjs";
import { report, verdict } from "./verdict.mjs";

// The schema constants + fingerprint live in the zero-dep record core (the dispatch hook validates
// with it at selection time); re-exported here so existing importers keep one entry point.
export {
  AGENTS,
  APPROVER,
  ENGINES,
  EVIDENCE_TYPES,
  fingerprintOf,
  KINDS,
  KNOWLEDGE_DIR,
  OUTCOMES,
  SCOPES,
  STAGES,
  STATUSES,
} from "./lib/field-knowledge-record.mjs";

let cachedTaxonomy;
const defaultTaxonomy = () => (cachedTaxonomy ??= loadTaxonomy());

/** The store file (repo-relative) a record belongs in. */
export function storeRel(r) {
  const leaf = r.scope === "universal" ? "all" : String(r.genre);
  return `${KNOWLEDGE_DIR}/${r.agent}/${r.scope}/${leaf}.jsonl`;
}

// A family is a taxonomy node with children: a category, or a category/subcategory.
function isFamilyNode(taxonomy, id) {
  const [c, s, ...rest] = String(id).split("/");
  if (Array.isArray(taxonomy?.ids))
    // the pd-gdk id list: a node some other id sits under
    return !rest.length && taxonomy.ids.some((t) => t.startsWith(`${id}/`));
  const cat = taxonomy?.categories?.[c];
  if (!cat || rest.length) return false;
  return s === undefined ? true : Boolean(cat.subcategories?.[s]);
}

function taxonomyGenreErrors(taxonomy, id, scope) {
  if (!taxonomy) return ["taxonomy unavailable — genre cannot be validated"];
  if (!resolveTaxonomyId(id, taxonomy).ok || id !== id.toLowerCase())
    return [`genre "${id}" is not a taxonomy id`];
  if (scope === "family" && !isFamilyNode(taxonomy, id))
    return [`family genre "${id}" must be a category or category/subcategory`];
  return [];
}

/**
 * Validate one record: the record core (fields, owner approval, fingerprint) plus the taxonomy genre
 * check and the leak scan. `taxonomy` (default: the shipped game-design taxonomy) checks genre ids;
 * `leakTokens` (lesson-leak inventory tokens) and `userNames` feed the leak scan. Pure; never throws.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateRecord(
  r,
  { taxonomy = defaultTaxonomy(), leakTokens = [], userNames = [] } = {},
) {
  const errors = recordErrors(r, {
    genreErrors: (id, scope) => taxonomyGenreErrors(taxonomy, id, scope),
  });
  if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, errors };
  // The leak scan, over the whole serialized record.
  const { scrubbed, total } = scrubBatch({ record: r }, { userNames });
  if (total > 0)
    errors.push(`outbound guard: ${Object.keys(scrubbed).join(", ")} found in the record`);
  const hit = findLeak(JSON.stringify(r), leakTokens);
  if (hit) errors.push(`names project content: "${hit.token}" (${hit.kind})`);
  return { ok: errors.length === 0, errors };
}

/** Every store file under `root` (repo-relative paths, sorted), authentic or not. */
export const storeFiles = (root = ".", fsLike = nodeFs) => listStoreFiles(root, fsLike);

/** Parse a JSONL store file: records + per-line parse errors. */
export function parseStore(text) {
  const records = [];
  const errors = [];
  String(text ?? "")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (!line.trim()) return;
      try {
        records.push(JSON.parse(line));
      } catch {
        errors.push(`line ${i + 1}: not JSON`);
      }
    });
  return { records, errors };
}

/** Validate the whole store under `root`: `{ files, records, problems: [{file, id, error}] }`. The
 * store holds DECIDED records only (a `nominated` row is a problem — nominations live in the project
 * outbox), and every file must match the shipped index (lib/field-knowledge-store.mjs). */
export function checkStore(root, deps, fsLike = nodeFs) {
  const problems = [];
  const ids = new Set();
  let records = 0;
  const store = readStore(root, fsLike);
  for (const s of store.skipped) problems.push({ file: s.file, id: "-", error: s.reason });
  for (const rel of store.missing)
    problems.push({ file: rel, id: "-", error: "listed in the index but missing" });
  const texts = new Map(store.files.map((f) => [f.file, f.text]));
  // A skipped file is still validated row by row, so --check names what is wrong inside it too.
  for (const s of store.skipped) texts.set(s.file, fsLike.readFileSync(join(root, s.file), "utf8"));
  const files = [...texts.keys()].sort();
  for (const file of files) {
    const parsed = parseStore(texts.get(file));
    for (const error of parsed.errors) problems.push({ file, id: "-", error });
    for (const r of parsed.records) {
      records++;
      const v = validateRecord(r, deps);
      for (const error of v.errors) problems.push({ file, id: r?.id ?? "?", error });
      if (r?.status === "nominated")
        problems.push({
          file,
          id: r.id ?? "?",
          error: "a nominated record in the store (the store holds decided records only)",
        });
      if (v.ok && storeRel(r) !== file)
        problems.push({ file, id: r.id, error: `belongs in ${storeRel(r)}` });
      if (ids.has(r?.id)) problems.push({ file, id: r.id, error: "duplicate id" });
      ids.add(r?.id);
    }
  }
  return { files: files.length, records, problems };
}

if (isEntrypoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--root");
  const root = i >= 0 ? argv[i + 1] : process.cwd();
  if (argv.includes("--pending")) {
    const list = pendingNominations(root);
    const done = exportedFingerprints(root);
    for (const r of list)
      console.log(
        `${r.id}  ${r.agent}/${r.scope}${r.genre ? `/${r.genre}` : ""}${done.has(r.fingerprint) ? "  [exported]" : ""}  ${r.claim}`,
      );
    const open = list.filter((r) => !done.has(r.fingerprint)).length;
    console.log(
      `[field-knowledge] ${list.length} nomination(s) in the outbox, ${open} not yet exported for the owner`,
    );
    process.exit(0);
  }
  const deps = {
    taxonomy: defaultTaxonomy(),
    leakTokens: leakInventory(root).tokens,
    userNames: gitUserNames(root),
  };
  const { files, records, problems } = checkStore(root, deps);
  for (const p of problems) console.error(`${p.file} ${p.id}: ${p.error}`);
  const unit = "field-knowledge record(s)";
  const v =
    records === 0
      ? verdict({
          status: "unverifiable",
          of: 0,
          unit,
          reason: `no records in ${files} store file(s)`,
        })
      : problems.length
        ? verdict({
            status: "fail",
            checked: records,
            of: records,
            unit,
            reason: `${problems.length} problem(s)`,
          })
        : verdict({ status: "pass", checked: records, of: records, unit });
  process.exit(report("field-knowledge", v));
}
