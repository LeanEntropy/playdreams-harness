// Ledger backfill: a full scan registers every media file, then the ledgers Jen and Sprite Studio
// already keep (cost ledger, asset sources, taste approvals, images.json, take.json) are folded into
// `enriched` events marked provenance "backfilled". A record the chokepoint already wrote
// (provenance "recorded") is never downgraded — only an approval is added to it. Idempotent: an
// enrichment whose fields the record already carries is skipped. `dryRun` writes nothing.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { appendEvent, COST_BASES, loadIndex, pathKey } from "./art-registry.mjs";
import { toRepoRel } from "./art-registry-media.mjs";
import { listMedia, scanArt } from "./art-registry-scan.mjs";
import { readGalleryLedgers } from "./companion-gallery.mjs";
import { isTakeId, paths, STORE_REL, storeRoot } from "./sprite-studio-paths.mjs";

const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
const str = (v) => (typeof v === "string" && v !== "" ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const BASE = { provenance: "backfilled", confidence: "partial" };
// loadIndex republishes index.json when it folds new events; a dry run must not, so its writes fail
// (loadIndex swallows a failed publish and keeps the in-memory fold).
const READ_ONLY_FS = {
  readFileSync,
  writeFileSync: () => {
    throw new Error("dry run");
  },
  renameSync: () => {
    throw new Error("dry run");
  },
  rmSync: () => {},
};

function relOf(repoRoot, p) {
  if (!str(p) || /^https?:\/\//i.test(p)) return null;
  try {
    return toRepoRel(repoRoot, p);
  } catch {
    return null;
  }
}

function merge(base, patch) {
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) ? merge(out[k], v) : v;
  return out;
}

const carries = (rec, fields) =>
  Object.entries(fields).every(([k, v]) => (isObj(v) ? carries(rec?.[k], v) : rec?.[k] === v));

function costFacts(rows) {
  const out = [];
  for (const r of rows) {
    if (r?.outcome !== "pass" || !str(r.payloadRef)) continue;
    const estUsd = num(r.estCostUsd);
    const actualUsd = num(r.actualCostUsd);
    const known = COST_BASES.includes(r.costBasis) ? r.costBasis : "table";
    const fields = {
      ...BASE,
      origin: "generated",
      generator: {
        tool: "jen-generate",
        provider: str(r.provider),
        model: str(r.model),
        op: str(r.operation),
      },
      cost: {
        estUsd,
        actualUsd,
        basis: estUsd == null && actualUsd == null ? "unknown" : known,
        currency: "USD",
        costEventId: str(r.eventId),
      },
    };
    if (str(r.prompt)) fields.prompt = { user: r.prompt, sent: null, sha256: null };
    if (str(r.assetKey)) fields.assetKey = r.assetKey;
    out.push({ path: r.payloadRef, fields });
  }
  return out;
}

function sourceFacts(rows) {
  return rows
    .filter((r) => str(r?.file))
    .map((r) => {
      const source = { url: str(r.url), license: str(r.license), author: str(r.attribution) };
      source.note = str(r.sourcePage);
      source.kind = "web";
      return { path: r.file, fields: { ...BASE, origin: "imported", source } };
    });
}

function readJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

const dirsIn = (p) => {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
};

function imageFacts(store) {
  const doc = readJson(paths(store).imagesIndex);
  const out = [];
  for (const img of Array.isArray(doc?.images) ? doc.images : []) {
    if (!str(img?.file)) continue;
    const g = isObj(img.generation) ? img.generation : null;
    const path = `${STORE_REL}/${img.file}`;
    if (!g) {
      out.push({ path, fields: { ...BASE, origin: "imported", source: { kind: "upload" } } });
      continue;
    }
    const params = {};
    for (const k of ["size", "quality", "background", "seed", "assetType"])
      if (["string", "number"].includes(typeof g[k])) params[k] = g[k];
    const fields = {
      ...BASE,
      origin: "generated",
      generator: {
        tool: "sprite-studio",
        provider: str(g.backend),
        model: str(g.model),
        op: str(g.op),
        params,
      },
      prompt: { user: null, sent: null, sha256: str(g.promptSha256) },
    };
    if (str(g.artDirectionFingerprint)) fields.artDirectionFingerprint = g.artDirectionFingerprint;
    out.push({ path, fields });
  }
  return out;
}

function takeFacts(store) {
  const p = paths(store);
  const out = [];
  for (const charId of dirsIn(store))
    for (const actionId of safe(() => dirsIn(p.actionsDir(charId))))
      for (const takeId of safe(() => dirsIn(p.takesDir(charId, actionId))).filter(isTakeId)) {
        const rec = readJson(p.takeRecord(charId, actionId, takeId));
        if (!isObj(rec)) continue;
        const dir = p.takeDir(charId, actionId, takeId);
        const clip = str(rec.clip?.file);
        const file = clip ? (isAbsolute(clip) ? clip : resolve(dir, clip)) : join(dir, "clip.mp4");
        if (!existsSync(file)) continue;
        const prov = isObj(rec.provenance) ? rec.provenance : {};
        const sent = str(rec.request?.prompt);
        const model = str(prov.modelId) ?? str(rec.request?.modelId);
        const fields = {
          ...BASE,
          confidence: sent && model ? "exact" : "partial",
          origin: "generated",
          generator: { tool: "sprite-studio", provider: str(prov.providerId), model, op: "video" },
          prompt: { user: null, sent, sha256: sent ? sha256(sent) : str(prov.promptSha256) },
        };
        out.push({ path: file, fields });
      }
  return out;
}

function safe(fn) {
  try {
    return fn();
  } catch {
    return [];
  }
}

/** Every ledger fact as `{ path, fields, approval? }`, in precedence order (later wins). */
export function ledgerFacts(repoRoot) {
  const { cost, taste, assetSources } = readGalleryLedgers(repoRoot);
  const store = storeRoot(repoRoot);
  const studio = existsSync(store) ? [...imageFacts(store), ...takeFacts(store)] : [];
  const approvals = taste
    .filter((r) => str(r?.payloadRef))
    .map((r) => ({ path: r.payloadRef, fields: { approved: true }, approval: true }));
  return [...sourceFacts(assetSources), ...costFacts(cost), ...studio, ...approvals];
}

export function backfillArt(repoRoot, { dryRun = false } = {}) {
  if (!dryRun) scanArt(repoRoot, { full: true });
  const media = listMedia(repoRoot);
  const index = loadIndex(repoRoot, dryRun ? { fsLike: READ_ONLY_FS } : {});
  // In a dry run an unregistered file stands in as the observed record the scan would write.
  const live = new Map();
  for (const rec of index.records.values()) if (!rec.supersededBy) live.set(rec.artId, rec);
  const lookup = (key) => index.byPath.get(key) ?? live.get(`new:${key}`) ?? null;
  for (const rel of media) {
    const key = pathKey(rel);
    if (index.byPath.has(key) || index.byMember.has(key)) continue;
    live.set(`new:${key}`, { artId: `new:${key}`, origin: "unknown", provenance: "unknown" });
  }
  const pendingFields = new Map();
  for (const fact of ledgerFacts(repoRoot)) {
    const rel = relOf(repoRoot, fact.path);
    const rec = rel && lookup(pathKey(rel));
    if (!rec || rec.supersededBy) continue;
    if (!fact.approval && rec.provenance === "recorded") continue;
    if (rec.provenance === "user-set") continue; // the artist's own source is never overwritten
    pendingFields.set(rec.artId, merge(pendingFields.get(rec.artId), fact.fields));
  }
  const enriched = { exact: 0, partial: 0 };
  const originAfter = new Map();
  for (const [artId, fields] of pendingFields) {
    const rec = live.get(artId);
    if (fields.origin) originAfter.set(artId, fields.origin);
    if (carries(rec, fields)) continue;
    if (fields.confidence in enriched) enriched[fields.confidence]++;
    if (!dryRun) appendEvent(repoRoot, { type: "enriched", artId, fields });
  }
  let unknown = 0;
  for (const rec of live.values())
    if ((originAfter.get(rec.artId) ?? rec.origin) === "unknown") unknown++;
  return { scanned: media.length, enriched, unknown };
}
