// release-manifest — the IMMUTABLE description of one store operation, named by an id derived from
// its content. A release approval (lib/release-approval.mjs) is minted for a manifest id, and every
// uploader recomputes the manifest from what it is about to send and compares ids: a different
// binary, listing bundle, app, account, track, operation, versionCode, app version, rollout,
// screenshot policy (skip / upload / replace — a replace DELETES the store's copies first), locale,
// TestFlight groups or tester notes is a different id, so an approval for one operation can never
// carry another (a destructive retry never rides a non-destructive approval).
//
// The id is `rel_<24 hex>`: sha256 over the fields in a FIXED order (never over createdAt), so the
// same operation always gets the same id. A manifest file is written once (exclusive create);
// writing different content under an existing id throws, readManifest re-derives the id from the
// stored fields, so a file edited by hand reads as tampered, never as approved, and the release
// guard (hooks/release-guard.mjs) denies tool writes under var/release/.
//
// Manifests live in the MAIN checkout's `.playdreams/var/release/manifests/` (committed with the
// game: the record of what was put up for approval). Pure helpers plus three small fs calls.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import path from "node:path";
import { VAR_DIR } from "../paths.mjs";

// Harness update manifests have a separate wire format from store approval records.
export { buildManifestDoc, verifyReleaseTree } from "./update-release.mjs";

export const RELEASE_DIR = `${VAR_DIR}/release`;
export const MANIFEST_DIR = `${RELEASE_DIR}/manifests`;
export const MANIFEST_SCHEMA = 1;
export const MANIFEST_ID_RE = /^rel_[0-9a-f]{24}$/;

// Order is part of the id: never reorder, only append. An appended field enters the id only when it
// is set, so every manifest written before it keeps its id (and its approvals and attempts).
export const MANIFEST_FIELDS = Object.freeze([
  "store",
  "app",
  "account",
  "track",
  "operation",
  "binarySha256",
  "bundleSha256",
  "versionCode",
  "appVersion",
  "rollout",
  // appended: in the id only when non-null (BASE_FIELD_COUNT)
  "screenshots",
  "locale",
  "groups",
  "changelogSha256",
  "fromTrack",
  "storeInfoSha256",
  "requirements",
]);
const BASE_FIELD_COUNT = 10;
// What a listing push does with the store's screenshots. null: the operation sends none.
export const SCREENSHOT_POLICIES = Object.freeze(["skip", "upload", "replace"]);

// What an approval can authorize. `lane:*` are the generated Fastfile's mutating lanes.
export const OPERATIONS = Object.freeze([
  "binary",
  "binary+listing",
  "promote",
  "promote+listing",
  "notes",
  "listing",
  "listing+submit",
  "binary+submit",
  "binary+listing+submit",
  "testflight",
  "testflight-external",
  "lane:publish_listing",
  "lane:repair_screenshots",
  "lane:deploy",
  "lane:deploy+submit",
  // Not an upload: the owner accepts what the first version code of an app commits them to
  // (lib/version-code.mjs).
  "first-version-code",
  // Not an upload: this build may go to this track without the checks in `requirements`
  // (lib/release-exception-approval.mjs).
  "release-exception",
]);

const EXCEPTED = /^\w+(:failed)?(,\w+(:failed)?)*$/;
const HEX64 = /^[0-9a-f]{64}$/;
const str = (v) => (v === undefined || v === null || v === "" ? null : String(v));

/** What fastlane accepts as a rollout: above 0, at most 1. */
export const rolloutOk = (v) => Number(v) > 0 && Number(v) <= 1;

/** The fields in canonical order and shape. Throws on an unknown store or operation. Pure. */
export function normalizeFields(f = {}) {
  const out = {};
  for (const k of MANIFEST_FIELDS) out[k] = str(f[k]);
  if (out.store !== "play" && out.store !== "apple")
    throw new Error(`release manifest: store must be play|apple, got ${out.store}`);
  if (!OPERATIONS.includes(out.operation))
    throw new Error(`release manifest: unknown operation ${out.operation}`);
  for (const k of ["binarySha256", "bundleSha256", "changelogSha256", "storeInfoSha256"]) {
    // The release records write a file's hash as sha256:<hex>; the id is over the hex alone.
    if (out[k] !== null) out[k] = out[k].toLowerCase().replace(/^sha256:/, "");
    if (out[k] !== null && !HEX64.test(out[k]))
      throw new Error(`release manifest: ${k} must be a sha256 hex digest`);
  }
  const exception = out.operation === "release-exception";
  if (exception ? !EXCEPTED.test(out.requirements ?? "") : out.requirements !== null)
    throw new Error("release manifest: an exception, and nothing else, names the checks it covers");
  if (exception) out.requirements = [...new Set(out.requirements.split(","))].sort().join(",");
  if (/^(binary|promote|lane:deploy|release-exc)/.test(out.operation) && out.binarySha256 === null)
    throw new Error(`release manifest: ${out.operation} needs the hash of the file`);
  if (out.rollout !== null && !rolloutOk(out.rollout))
    throw new Error(`release manifest: rollout must be above 0 and at most 1, got ${out.rollout}`);
  if (out.rollout !== null) out.rollout = String(Number(out.rollout));
  // Anything but a plain whole number stays the text it is: 1.20 is another build than 1.2, and a very
  // long number would be rounded to its neighbour.
  if (/^\d+$/.test(out.versionCode ?? "") && Number.isSafeInteger(Number(out.versionCode)))
    out.versionCode = String(Number(out.versionCode));
  if (out.screenshots !== null && !SCREENSHOT_POLICIES.includes(out.screenshots))
    throw new Error(
      `release manifest: screenshots must be skip|upload|replace, got ${out.screenshots}`,
    );
  if (out.groups !== null) {
    const g = [
      ...new Set(
        out.groups
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ].sort();
    out.groups = g.length ? g.join(",") : null;
  }
  return out;
}

/** `rel_<24 hex>` over the canonical fields. Pure. */
export function manifestId(fields) {
  const n = normalizeFields(fields);
  const keys = MANIFEST_FIELDS.filter((k, i) => i < BASE_FIELD_COUNT || n[k] !== null);
  const body = JSON.stringify(keys.map((k) => [k, n[k]]));
  return `rel_${createHash("sha256").update(body).digest("hex").slice(0, 24)}`;
}

/** A new manifest object (not yet written). Pure. */
export function buildManifest(fields, { now = new Date() } = {}) {
  const n = normalizeFields(fields);
  return { schema: MANIFEST_SCHEMA, id: manifestId(n), fields: n, createdAt: now.toISOString() };
}

export const manifestPath = (root, id) => path.join(root, MANIFEST_DIR, `${id}.json`);

const sameFields = (a, b) => MANIFEST_FIELDS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));

/**
 * Write a manifest once. Same id + same fields again → the stored one, `written: false`. Same id
 * with different fields (a hand edit, a forged id) throws: a written manifest is never changed.
 */
export function writeManifest(root, manifest, fs = nodeFs) {
  if (!MANIFEST_ID_RE.test(manifest?.id) || manifestId(manifest.fields) !== manifest.id)
    throw new Error("release manifest: the id does not match its fields");
  const p = manifestPath(root, manifest.id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  try {
    fs.writeFileSync(p, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  } catch (e) {
    if (e?.code !== "EEXIST") throw e;
    const prev = readManifest(root, manifest.id, fs);
    if (prev.ok && sameFields(prev.manifest.fields, manifest.fields))
      return { written: false, manifest: prev.manifest, path: p };
    throw new Error(
      `release manifest ${manifest.id} already exists with different content — manifests are immutable`,
    );
  }
  return { written: true, manifest, path: p };
}

/** → { ok: true, manifest } | { ok: false, reason }. A file whose fields no longer hash to its id is tampered. */
export function readManifest(root, id, fs = nodeFs) {
  if (!MANIFEST_ID_RE.test(String(id ?? "")))
    return { ok: false, reason: `not a manifest id: ${id}` };
  let m;
  try {
    m = JSON.parse(fs.readFileSync(manifestPath(root, id), "utf8"));
  } catch {
    return { ok: false, reason: `no release manifest ${id}` };
  }
  let derived = null;
  try {
    derived = manifestId(m?.fields);
  } catch {
    derived = null;
  }
  if (m?.id !== id || derived !== id)
    return {
      ok: false,
      reason: `release manifest ${id} was edited after it was written (tampered)`,
    };
  return { ok: true, manifest: m };
}

/** The operation a store-deploy upload performs. Pure. */
export function uploadOperation(o) {
  const { store, mode, hasBinary, publishMetadata, releaseNotesOnly, submit, testflight } = o;
  if (releaseNotesOnly) return "notes";
  if (store === "apple") {
    if (testflight && (submit || publishMetadata))
      throw new Error("release manifest: a TestFlight upload never submits or publishes a listing");
    if (testflight) return "testflight";
    const base = hasBinary ? "binary" : null;
    const parts = [base, publishMetadata || !base ? "listing" : null, submit ? "submit" : null];
    return parts.filter(Boolean).join("+");
  }
  const base = mode === "promote" ? "promote" : "binary";
  return publishMetadata ? `${base}+listing` : base;
}

/** One line a person can read before approving. Pure. */
export function manifestSummary(m) {
  const f = m?.fields ?? {};
  const sendsPlayBuild = f.store === "play" && /^(binary|promote|lane:deploy)/.test(f.operation);
  const submitsBuild = f.operation === "listing+submit" ? f.versionCode : null;
  const short = (h) => (h ? `${h.slice(0, 12)}…` : "none");
  return (
    `${f.operation} → ${f.store} ${f.app ?? "(no app id)"} track ${f.track}` +
    `${f.fromTrack ? ` from ${f.fromTrack}` : ""}` +
    `${f.versionCode ? ` versionCode ${f.versionCode}` : ""}` +
    `${f.appVersion ? ` version ${f.appVersion}` : ""}` +
    `${f.rollout ? ` rollout ${f.rollout}` : sendsPlayBuild ? " rollout to everyone on the track" : ""}` +
    `${submitsBuild ? ` · submits build ${submitsBuild} from App Store Connect, not checked by PlayDreams` : ""}` +
    `${f.screenshots ? ` · screenshots ${f.screenshots === "replace" ? "REPLACE (deletes the store's copies)" : f.screenshots}` : ""}` +
    `${f.locale ? ` · locale ${f.locale}` : ""}${f.groups ? ` · groups ${f.groups}` : ""}` +
    ` · binary ${short(f.binarySha256)}` +
    `${f.storeInfoSha256 ? ` with AppStoreInfo.plist ${short(f.storeInfoSha256)}` : ""}` +
    ` · listing ${short(f.bundleSha256)} · account ${f.account ?? "NOT NAMED"}`
  );
}
