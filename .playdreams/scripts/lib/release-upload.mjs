// release-upload — the store-deploy side of a release manifest: what an `upload` is about to send,
// reduced to manifest fields (lib/release-manifest.mjs). Kept out of store-deploy.mjs, which sits far
// over the line cap.
//
// ACCOUNT is an identity, never a secret: Apple's App Store Connect issuer + key id, and for Play a
// short sha256 fingerprint of the service-account key file (the file is hashed, never parsed or
// printed). BUNDLE is the listing tree hash, and only for an operation that sends listing bytes; a
// binary-only push sends none, so its bundle is null and a listing edit does not void its approval.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import path from "node:path";
import { captureSnapshot } from "../publish-ledger.mjs";
import { ledgerRootFor } from "../publish-ledger-root.mjs";
import { sha256File } from "../release-verify-record.mjs";
import { mainCheckoutRootFs } from "./env-worktree.mjs";
import { storeInfoHash } from "./release-apple-tool.mjs";
import { buildManifest, uploadOperation } from "./release-manifest.mjs";

/** Who the push authenticates as. Never returns key material. */
export function accountIdentity(store, env = {}, fs = nodeFs) {
  if (store === "apple") {
    const issuer = env.APPLE_ASC_ISSUER_ID || "";
    const key = env.APPLE_ASC_KEY_ID || "";
    return issuer || key ? `asc:${issuer}/${key}` : null;
  }
  const p = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!p) return null;
  try {
    const h = createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    return `play-sa:${h.slice(0, 16)}`;
  } catch {
    return `play-sa:unreadable:${path.basename(String(p))}`;
  }
}

/** Does the approval name the account? Without its key, or with one that can't be read, it can't. */
export const accountNamed = (account) => !!account && !account.startsWith("play-sa:unreadable:");

const safeHash = (p, hashFn) => {
  try {
    return p ? hashFn(p) : null;
  } catch {
    return null;
  }
};

/** The listing tree hash for the dirs a store's push reads, or null when there is no tree. */
export function listingTreeHash({
  spec,
  metadataRoot,
  store,
  track,
  snapshotFn = captureSnapshot,
}) {
  const dirs = [...new Set([spec?.metadataDir, spec?.screenshotsDir].filter(Boolean))];
  const s = snapshotFn({ root: metadataRoot, metadataRoot, dirs, store, track, write: false });
  return s?.ok ? s.treeHash : null;
}

/**
 * The manifest fields of one `store-deploy upload`, from its parsed args, its resolved upload plan
 * and the env. Pure over the injected hash/snapshot functions.
 */
export function uploadManifestFields({
  args,
  plan,
  spec,
  env = {},
  hashFn = sha256File,
  snapshotFn = captureSnapshot,
  fs = nodeFs,
}) {
  const store = args.store;
  const binaryPath =
    plan?.opts?.aab ?? plan?.opts?.ipa ?? (store === "apple" ? args.artifact : null);
  const binarySha256 =
    safeHash(binaryPath, hashFn) ??
    (plan?.mode === "promote" ? (plan?.verify?.record?.artifactHash ?? null) : null);
  if (binaryPath && !binarySha256) throw new Error(`${binaryPath} could not be read`);
  const operation = uploadOperation({
    store,
    mode: plan?.mode,
    hasBinary: Boolean(binaryPath),
    publishMetadata: args.publishMetadata,
    releaseNotesOnly: args.releaseNotesOnly,
    submit: args.submit,
    testflight: args.testflight,
  });
  // deliver gets the number only to choose the build it submits (store-deploy uploadArgs).
  const named = store === "play" || (args.submit && !binaryPath) ? args.versionCode : null;
  const sendsListing = Boolean(args.publishMetadata || args.releaseNotesOnly);
  const track = store === "apple" ? (args.testflight ? "testflight" : "app-store") : args.track;
  return {
    store,
    app: store === "apple" ? env.APPLE_APP_BUNDLE_ID : env.GOOGLE_PLAY_PACKAGE_NAME,
    account: accountIdentity(store, env, fs),
    track,
    operation,
    binarySha256,
    bundleSha256: sendsListing
      ? listingTreeHash({ spec, metadataRoot: args.metadataRoot, store, track, snapshotFn })
      : null,
    versionCode: plan?.versionCode ?? plan?.verify?.record?.versionCode ?? named ?? null,
    appVersion: store === "apple" ? (args.appVersion ?? null) : null,
    rollout: args.rollout ?? null,
    screenshots: screenshotPolicy(args),
    fromTrack: plan?.opts?.fromTrack ?? null,
    storeInfoSha256: storeInfoHash(plan?.opts?.ipa, { hashFn }),
  };
}

/**
 * What an Apple listing push does with App Store Connect's screenshots, exactly as store-deploy's
 * deliver args decide it (uploadArgs): skip, upload, or replace (deletes Apple's copies first).
 * null when the push sends no screenshots at all (Play, a binary push, release notes only).
 */
export function screenshotPolicy(args) {
  if (args.store !== "apple" || !args.publishMetadata || args.releaseNotesOnly) return null;
  if (args.skipScreenshots) return "skip";
  return args.overwriteScreenshots ? "replace" : "upload";
}

/**
 * Where manifests and approvals live: the MAIN checkout of the ledger root, because the approval is
 * minted by the UserPromptSubmit hook in the main checkout even when the upload runs in a worktree.
 */
export function releaseRootFor(project, fs = nodeFs) {
  const ledgerRoot = ledgerRootFor(project);
  return mainCheckoutRootFs(ledgerRoot, fs, () => {}) ?? ledgerRoot;
}

/** The manifest for an upload (built, not written). */
export function uploadManifest(opts, { now } = {}) {
  return buildManifest(uploadManifestFields(opts), now ? { now } : {});
}
