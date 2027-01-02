// The harness distribution (signed once a key is pinned), independent of store upload approvals.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import path from "node:path";
import { loadKeys, pinsDeclared, verifyEnvelope } from "./compat-sign.mjs";
import { OVERLAY_DIR } from "./private-overlay.mjs";
import { fail, location, relativeFile, releaseFiles, TEMPLATE } from "./release-files.mjs";
import { compareVersion } from "./update-summary.mjs";

export { releaseFiles };

const RELEASE = ".playdreams/release-manifest.json";
const STAMP = ".playdreams/update-source.json";
const PINS = ".playdreams/update-keys.json";
// Files read or written at the same time while a release is checked.
const AT_ONCE = 16;
const FORMAT = "pd-release-manifest/1";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Repo selection has legacy defaults. Publisher trust requires an actual stamp.
export function readDistribution(root, fs = nodeFs) {
  try {
    const { distribution } = JSON.parse(fs.readFileSync(location(fs, root, STAMP), "utf8"));
    if (typeof distribution === "string" && distribution.trim() === distribution)
      return distribution || null;
  } catch {
    // A missing or malformed stamp cannot authorize any distribution.
  }
  return null;
}

export function buildManifestDoc(root, { files, version, distribution, fs = nodeFs }) {
  const names = [...new Set(Array.from(files, relativeFile))].sort();
  const entries = names
    .filter((rel) => rel !== RELEASE)
    .map((rel) => [rel, digest(fs.readFileSync(location(fs, root, rel)))]);
  return { format: FORMAT, distribution, version, files: Object.fromEntries(entries) };
}

// Signing is DORMANT until a key is pinned; a corrupt pin is not "none" (fails closed, NO_KEYS).
export const signingEnabled = (root, { fs = nodeFs } = {}) =>
  pinsDeclared(root, { fs, file: PINS });

/** Check authentication before interpreting the install plan. A lazy file list can
 * read signed metadata via read(), which checks and stages those exact bytes too.
 * Dormant (`signing` false): hashes checked if a manifest exists, never older; override as before. */
export async function verifyReleaseTree(
  root,
  {
    keys,
    distribution,
    installedVersion,
    files,
    fs = nodeFs,
    allowUnsigned = false,
    signing = keys?.size > 0,
    createStage,
    log = console.log,
  },
) {
  const owner = allowUnsigned === true;
  const verified = !owner && signing === true;
  if (verified && !keys?.size)
    return fail("NO_KEYS", "The pinned publisher keys in update-keys.json are not valid.");
  let env, template;
  try {
    if (fs.existsSync(path.join(root, RELEASE))) {
      env = JSON.parse(fs.readFileSync(location(fs, root, RELEASE), "utf8"));
    } else {
      if (verified) return fail("UNSIGNED", "The source has no release manifest.");
      if (owner) log("[update] WARNING: no release manifest: file integrity is NOT checked");
      // Reuse these exact bytes for the install plan and stage, including the rollback check.
      template = fs.readFileSync(location(fs, root, TEMPLATE));
      env = { format: FORMAT, version: JSON.parse(template).templateVersion, files: {} };
    }
  } catch {
    return fail("BAD_SIGNATURE", "The release or template manifest is unreadable.");
  }
  let doc;
  if (!verified) {
    // An envelope's signature cannot be checked without a pin; its file hashes still are.
    doc = env?.format === FORMAT ? env : env?.doc;
  } else {
    if (env?.format === FORMAT || !env?.sig)
      return fail("UNSIGNED", "The release manifest is unsigned.");
    const signed = verifyEnvelope(env, keys);
    if (!signed.ok) {
      if (typeof env.keyId === "string" && !keys.has(env.keyId))
        return fail("UNTRUSTED_KEY", "The signing key is not pinned in this installation.");
      return fail("BAD_SIGNATURE", "The publisher signature did not verify.");
    }
    doc = signed.doc;
    if (
      typeof distribution !== "string" ||
      !distribution.trim() ||
      distribution !== doc.distribution
    )
      return fail("DISTRIBUTION_MISMATCH", "Installed and signed distributions must match.");
  }
  if (
    doc?.format !== FORMAT ||
    typeof doc.version !== "string" ||
    !/^\d+(\.\d+){0,2}(-codex\.\d+)?$/.test(doc.version) ||
    !doc.files ||
    typeof doc.files !== "object" ||
    Array.isArray(doc.files)
  )
    return fail("BAD_SIGNATURE", "Invalid release manifest format or version.");
  const order = installedVersion == null ? 0 : compareVersion(doc.version, installedVersion);
  if (order === null && owner)
    log("[update] WARNING: unparseable installed version: rollback protection is unavailable.");
  else if (order !== null && order < 0 && owner)
    // The owner's deliberate downgrade (incident recovery). Only the owner can pass --allow-unsigned
    // (codex-exec-guard denies it to the agent); a normal update, signed or dormant, never goes back.
    log(
      `[update] WARNING: downgrading from ${installedVersion} to ${doc.version} (--allow-unsigned). Rollback protection is off for this run; a normal update never installs an older release.`,
    );
  else if (order === null || order < 0)
    return fail(
      "ROLLBACK",
      "The release is older than the installed version or cannot be compared.",
    );

  const checked = new Set();
  let current = TEMPLATE;
  let stage;
  function listed(rel) {
    current = relativeFile(rel);
    if (!template && !Object.hasOwn(doc.files, current))
      throw fail("NOT_LISTED", `Missing release entry: ${current}`);
    return current;
  }
  function matches(name, bytes) {
    if (!template && digest(bytes) !== doc.files[name])
      throw fail("HASH_MISMATCH", `SHA-256 mismatch: ${name}`);
  }
  // Where the checked bytes themselves are kept, or null when they are not staged.
  function stagePath(name) {
    if (!createStage || (owner && isTrustFile(name))) return null;
    stage ??= createStage();
    const target = path.join(stage, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    return target;
  }
  function read(rel) {
    const name = listed(rel);
    const bytes =
      template && name === TEMPLATE ? template : fs.readFileSync(location(fs, root, name));
    matches(name, bytes);
    const target = stagePath(name);
    if (target) fs.writeFileSync(target, bytes, { flag: "wx" });
    checked.add(name);
    return bytes;
  }
  // read() for several files at once. Nothing of a batch is staged before all of it matched.
  async function readBatch(rels) {
    const files = await inOrder(rels, async (rel) => {
      const name = listed(rel);
      if (template && name === TEMPLATE) return { name, bytes: template };
      const bytes = await fs.promises.readFile(location(fs, root, name));
      // The read may start later than the check above: no link may have replaced the file.
      location(fs, root, name);
      matches(name, bytes);
      return { name, bytes };
    });
    await inOrder(files, async ({ name, bytes }) => {
      const target = stagePath(name);
      if (target) await fs.promises.writeFile(target, bytes, { flag: "wx" });
      checked.add(name);
    });
  }
  // Waits for all of them (the caller deletes the stage after a failure) and reports the first
  // bad file in list order, whichever failed first.
  async function inOrder(items, work) {
    const done = await Promise.allSettled(items.map(work));
    const bad = done.findIndex((d) => d.status === "rejected");
    if (bad < 0) return done.map((d) => d.value);
    current = items[bad].name ?? items[bad];
    throw done[bad].reason;
  }
  try {
    const required = typeof files === "function" ? files(read, doc.version) : files;
    // Check both directions. A directory walk alone misses deleted files, while
    // the signed list alone misses additions under a managed directory.
    const rest = [...new Set([...(required ?? []), ...Object.keys(doc.files)])].filter(
      (rel) => !checked.has(rel),
    );
    // A fake filesystem (tests) has no promises: one file at a time.
    if (fs !== nodeFs) for (const rel of rest) read(rel);
    else while (rest.length) await readBatch(rest.splice(0, AT_ONCE));
  } catch (err) {
    if (err?.ok === false) return err;
    return fail("HASH_MISMATCH", `Could not verify release file: ${current}`);
  }
  return { ok: true, version: doc.version };
}

function isTrustFile(rel) {
  const file = rel.toLowerCase();
  const overlay = OVERLAY_DIR.join("/") + "/";
  const name = file.startsWith(overlay) ? file.slice(overlay.length) : file;
  return name === PINS || name === STAMP;
}

const nextStep = {
  NO_KEYS: "Restore .playdreams/update-keys.json from the official repository.",
  UNTRUSTED_KEY: "Check the publisher's key rotation instructions before trying another release.",
  BAD_SIGNATURE: "Fetch a fresh, signed copy from the official repository.",
  HASH_MISMATCH: "Discard the changed copy and retry from a clean release checkout.",
  NOT_LISTED: "Use a complete official release without extra managed files.",
  ROLLBACK: "Check the installed version and choose an equal or newer release.",
  UNSIGNED: "Choose a published release with a signed manifest.",
  DISTRIBUTION_MISMATCH: "Check the installed distribution stamp and use its matching release.",
};

/** Both installers must authenticate the fetched tree before importing from the isolated copy. */
export async function verifyAndStage({
  fetchedRoot,
  cwd,
  fsLike = nodeFs,
  fromVersion,
  allowUnsigned,
  createStage,
  log = console.log,
  isExcludedPath,
}) {
  if (allowUnsigned === true)
    log(
      "[update] WARNING: --allow-unsigned skips publisher signature verification for this run only. The source can run arbitrary code.",
    );
  let sourceRoot = fetchedRoot;
  const signing = signingEnabled(cwd, { fs: fsLike });
  if (!signing && allowUnsigned !== true)
    log("[update] Release signing is off (no publisher key pinned): no signature check.");
  const result = await verifyReleaseTree(fetchedRoot, {
    keys: loadKeys(cwd, { fs: fsLike, file: PINS }),
    signing,
    distribution: readDistribution(cwd, fsLike),
    installedVersion: fromVersion,
    allowUnsigned,
    log,
    fs: fsLike,
    createStage: fsLike === nodeFs ? () => (sourceRoot = createStage()) : null,
    files: (read, version) =>
      releaseFiles(fetchedRoot, { fs: fsLike, read, version, isExcludedPath }),
  });
  if (!result.ok) {
    log(
      `[update] ${result.code}: ${result.reason} ${nextStep[result.code]} See docs/updating-and-removing.md § Signed updates.`,
    );
    return result;
  }
  // The source's own mark was left out of the stage; the installer asks for one, so: the project's.
  const mark = path.join(cwd, STAMP);
  if (allowUnsigned === true && sourceRoot !== fetchedRoot && fsLike.existsSync(mark)) {
    fsLike.mkdirSync(path.dirname(path.join(sourceRoot, STAMP)), { recursive: true });
    fsLike.copyFileSync(mark, path.join(sourceRoot, STAMP));
  }
  if (allowUnsigned === true)
    log("[update] Kept the installed update-keys.json and update-source.json for this run.");
  return { ...result, sourceRoot };
}
