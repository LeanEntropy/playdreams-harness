// Stored plans (plan "Approvals bound to resolved content"). A paid action's `resolve` renders its
// run into a plan; this module freezes it content-addressed and write-once at
// `<studio store>/plans/<planDigest>.json` (inside the project, never AppData/Temp/home). Each ref
// and the art-direction file are pinned by their BYTES: snapshotted as registry blobs
// (storeRefBlobs) and recorded as { sha256, blob }, never as a live path, so an edit after the quote
// changes the digest and the approved run reads the snapshot, not the file. Builtins only.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { registryPaths } from "./art-registry.mjs";
import { storeRefBlobs } from "./art-registry-record.mjs";

export const PLANS_SUBDIR = "plans";
const DIGEST_RE = /^[0-9a-f]{64}$/;
const BLOB_RE = /^blobs\/[0-9a-f]{64}\.[a-z0-9]{1,8}$/;
const fail = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** Sorted keys, undefined fields dropped: one text per content, at freeze and at read. */
export function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

export const planDigestOf = (plan) => sha256(canonicalJson(plan));

export function planPath(root, planDigest) {
  if (typeof planDigest !== "string" || !DIGEST_RE.test(planDigest))
    throw fail("BAD_PLAN_DIGEST", "a plan digest is 64 lowercase hex characters");
  return join(root, PLANS_SUBDIR, `${planDigest}.json`);
}

/** One file pinned by its bytes: { sha256, blob } (plus `extra`), the live path dropped. */
function pin(repoRoot, { path, ...extra }) {
  const bytes = readFileSync(path);
  const [stored] = storeRefBlobs(repoRoot, [{ role: extra.role ?? "ref", path, bytes }]);
  return { ...extra, sha256: stored.sha256, blob: stored.blob };
}

/**
 * Freeze `plan`: every `refs[i]` and `artDirection` given as `{ path, ... }` is pinned by its bytes
 * (`repoRoot` is where the registry blobs go). Returns { plan (the stored form), planDigest, path };
 * the same content always lands on the same file, and an existing file is never rewritten.
 */
export function freezePlan(root, plan, { repoRoot = process.cwd() } = {}) {
  const stored = { ...plan };
  if (Array.isArray(plan.refs))
    stored.refs = plan.refs.map((r) => (r?.path ? pin(repoRoot, r) : r));
  if (plan.artDirection?.path) {
    const ad = pin(repoRoot, { role: "art-direction", ...plan.artDirection });
    stored.artDirection = { ...ad, fingerprint: ad.sha256.slice(0, 8) };
  }
  const text = canonicalJson(stored);
  const planDigest = sha256(text);
  const path = planPath(root, planDigest);
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, text, { flag: "wx" });
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    readPlan(root, planDigest); // an existing file must still be what its name says
  }
  return { plan: stored, planDigest, path };
}

/** The stored plan, verified against its own name; a file that no longer hashes to it is refused. */
export function readPlan(root, planDigest) {
  const path = planPath(root, planDigest);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw fail("PLAN_NOT_FOUND", `no stored plan ${planDigest}`);
  }
  let plan;
  try {
    plan = JSON.parse(text);
  } catch {
    throw fail("PLAN_TAMPERED", `stored plan ${planDigest} is not JSON`);
  }
  if (planDigestOf(plan) !== planDigest)
    throw fail("PLAN_TAMPERED", `stored plan ${planDigest} no longer matches its digest`);
  return plan;
}

/**
 * The absolute path of a pinned file's blob, checked against its sha256 (`verify: false` skips the
 * check, for tests). A blob that changed under its name is refused rather than sent to a provider.
 */
export function blobPath(repoRoot, pinned, { verify = true } = {}) {
  if (typeof pinned?.blob !== "string" || !BLOB_RE.test(pinned.blob))
    throw fail("PLAN_TAMPERED", "a pinned file names no valid blob");
  const abs = join(registryPaths(repoRoot).dir, pinned.blob);
  if (verify && sha256(readFileSync(abs)) !== pinned.sha256)
    throw fail("PLAN_TAMPERED", `blob ${pinned.blob} no longer matches its sha256`);
  return abs;
}
