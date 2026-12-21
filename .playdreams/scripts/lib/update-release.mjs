// The harness distribution (signed once a key is pinned), independent of store upload approvals.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import path from "node:path";
import { loadKeys, pinsDeclared, verifyEnvelope } from "./compat-sign.mjs";
import { DEV_MARKER, OVERLAY_DIR, OVERLAY_MARKER } from "./private-overlay.mjs";
import { compareVersion } from "./update-summary.mjs";

const RELEASE = ".playdreams/release-manifest.json";
const TEMPLATE = ".playdreams/template-manifest.json";
const STAMP = ".playdreams/update-source.json";
const PINS = ".playdreams/update-keys.json";
const FORMAT = "pd-release-manifest/1";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function relativeFile(rel) {
  if (typeof rel !== "string" || /[:\0]/.test(rel)) throw new Error("Invalid release path");
  const name = rel.replaceAll("\\", "/");
  if (name.split("/").some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part)))
    throw new Error("Invalid release path");
  return name;
}

// Neither a file nor any of its ancestors may redirect a read out of the checkout.
function location(fs, root, rel, directory = false) {
  const parts = relativeFile(rel).split("/");
  let p = root;
  for (const [i, part] of parts.entries()) {
    p = path.join(p, part);
    if (!fs.lstatSync) continue;
    const stat = fs.lstatSync(p);
    const expectDir = directory || i < parts.length - 1;
    if (expectDir ? !stat.isDirectory() : !stat.isFile())
      throw new Error("Unexpected release file type");
  }
  return p;
}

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

const fail = (code, reason) => ({ ok: false, code, reason });

// Signing is DORMANT until a key is pinned; a corrupt pin is not "none" (fails closed, NO_KEYS).
export const signingEnabled = (root, { fs = nodeFs } = {}) =>
  pinsDeclared(root, { fs, file: PINS });

/** Check authentication before interpreting the install plan. A lazy file list can
 * read signed metadata via read(), which checks and stages those exact bytes too.
 * Dormant (`signing` false): hashes checked if a manifest exists, never older; override as before. */
export function verifyReleaseTree(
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
    !/^\d+(\.\d+){0,2}$/.test(doc.version) ||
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
  function read(rel) {
    current = relativeFile(rel);
    if (!template && !Object.hasOwn(doc.files, current))
      throw fail("NOT_LISTED", `Missing release entry: ${current}`);
    const bytes =
      template && current === TEMPLATE ? template : fs.readFileSync(location(fs, root, current));
    if (!template && digest(bytes) !== doc.files[current])
      throw fail("HASH_MISMATCH", `SHA-256 mismatch: ${current}`);
    if (createStage && !(owner && isTrustFile(current))) {
      stage ??= createStage();
      const target = path.join(stage, current);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes, { flag: "wx" });
    }
    checked.add(current);
    return bytes;
  }
  try {
    const required = typeof files === "function" ? files(read, doc.version) : files;
    // Check both directions. A directory walk alone misses deleted files, while
    // the signed list alone misses additions under a managed directory.
    for (const rel of new Set([...(required ?? []), ...Object.keys(doc.files)])) {
      if (!checked.has(rel)) read(rel);
    }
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
export function verifyAndStage({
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
  const result = verifyReleaseTree(fetchedRoot, {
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
  if (allowUnsigned === true)
    log("[update] Kept the installed update-keys.json and update-source.json for this run.");
  return { ...result, sourceRoot };
}

// Include every engine/profile before filtering for this project. The installer
// walks whole directories and can also read a dev checkout's mirrored overlay.
// Use physical paths here so the staged tree retains the same overlay semantics.
export function releaseFiles(root, { fs = nodeFs, isExcludedPath, read, version } = {}) {
  const bytes = read ?? ((rel) => fs.readFileSync(location(fs, root, rel)));
  const manifest = JSON.parse(bytes(TEMPLATE));
  if (version != null && version !== manifest.templateVersion)
    throw fail("HASH_MISMATCH", "Template version differs from the release manifest.");
  const files = new Set([TEMPLATE]);
  const exists = (rel) => fs.existsSync(path.join(root, rel));
  const marker = DEV_MARKER.join("/");
  const overlay = OVERLAY_DIR.join("/");
  const index = `${overlay}/${OVERLAY_MARKER}`;
  const layers = [""];
  const plans = [manifest.managed ?? {}];
  if (exists(marker) && exists(index)) {
    files.add(marker);
    files.add(index);
    plans.push(JSON.parse(bytes(index)).managed ?? {});
    layers.push(`${overlay}/`);
  }
  const excludes = manifest.managed?.excludeDirectories ?? [];
  const excluded = (rel) => isExcludedPath(rel, { excludes });
  function walk(prefix, dir) {
    if (!exists(prefix + dir)) return;
    const at = location(fs, root, prefix + dir, true);
    for (const e of fs.readdirSync(at, { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(prefix, rel);
      } else if (!excluded(rel)) files.add(prefix + rel);
    }
  }
  for (const plan of plans) {
    for (const d of plan.directories ?? []) {
      const dir = relativeFile(d.replace(/\/+$/, ""));
      for (const prefix of layers) walk(prefix, dir);
    }
    for (const f of plan.files ?? []) {
      const rel = relativeFile(f);
      if (excluded(rel)) continue;
      const prefix = layers.find((p) => exists(p + rel));
      files.add((prefix ?? "") + rel);
    }
  }
  // Direct imports, sidecars, classification inputs and the external package seed
  // can be used even if accidentally omitted from managed.files.
  for (const rel of [
    ".playdreams/scripts/install-into.mjs",
    ".playdreams/scripts/engine-track.mjs",
    ".playdreams/scripts/mcp-build.mjs",
    ".playdreams/scripts/smoke-import.mjs",
    ".playdreams/scripts/resolve-sidecars.mjs",
    ".playdreams/scripts/model-router.mjs",
    ".playdreams/mcp-external/package.json",
    ".playdreams/seed-hashes.json",
    ".playdreams/stock-hashes.json",
  ])
    if (exists(rel)) files.add(rel);
  return [...files].sort();
}
