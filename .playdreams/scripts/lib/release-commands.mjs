// release-commands — the approval half of every uploader, as functions store-deploy.mjs calls and
// answers in its JSON contract (each returns { result, code }; nothing here exits or prints):
//   authorizeUpload  — `upload`: write the manifest, gate it (lib/release-gate.mjs), spend the approval.
//   laneApproval     — `lane-approval`: the same for a generated Fastfile lane, which shells out to it
//                      before it touches the store (replaces the agent-passable `confirm:yes`).
//   laneOutcome      — `lane-outcome`: the lane reports how its push ended.
//   reconcileCommand — `reconcile`: what the store holds after an unknown outcome. A Play binary or
//                      promotion is looked up on the track (fastlane google_play_track_version_codes);
//                      anything else takes `--observed landed|absent` from whoever looked.

import { consumeApproval, reconcile, recordOutcome, releaseGate } from "./release-gate.mjs";
import {
  buildManifest,
  manifestSummary,
  readManifest,
  writeManifest,
} from "./release-manifest.mjs";
import { accountIdentity, listingTreeHash } from "./release-upload.mjs";

const blocked = (manifest, gate, cmd) => ({
  result: {
    cmd,
    status: gate.status,
    manifestId: manifest.id,
    manifest: manifestSummary(manifest),
    ...(gate.phrase ? { approvalPhrase: gate.phrase } : {}),
    detail: gate.reason,
    next: gate.next,
  },
  code: 1,
});

/** Write + gate + consume for one upload. → { ok: true, approval } | { ok: false, result, code }. */
export function authorizeUpload({ releaseRoot, manifest, env = {}, now = new Date() }) {
  writeManifest(releaseRoot, manifest);
  const gate = releaseGate(releaseRoot, manifest.id, { now, env });
  if (!gate.ok) return { ok: false, ...blocked(manifest, gate, "upload") };
  const spent = consumeApproval(releaseRoot, gate.token, { now });
  if (!spent.ok)
    return {
      ok: false,
      ...blocked(manifest, { ...spent, next: "ask for a new approval" }, "upload"),
    };
  return { ok: true, approval: spent.approval };
}

const LANE_OPS = {
  publish_listing: "lane:publish_listing",
  repair_screenshots: "lane:repair_screenshots",
  deploy: "lane:deploy",
  deploy_submit: "lane:deploy+submit",
};

/**
 * The manifest fields of one Fastfile lane run. A lane that uploads a binary must name it
 * (--artifact, resolved once by the lane and handed to the upload action too): an approval is never
 * minted for "whatever binary the upload action discovers".
 */
export function laneFields({ args, spec, env = {}, hashFn }) {
  const lane = args.lane;
  const op =
    lane === "beta" ? (args.external ? "testflight-external" : "testflight") : LANE_OPS[lane];
  if (!op) throw new Error(`lane-approval: unknown lane ${lane}`);
  const uploadsBinary = lane === "deploy" || lane === "deploy_submit" || op === "testflight";
  if (uploadsBinary && !args.artifact)
    throw new Error(`lane-approval: lane ${lane} uploads a binary and must name it (--artifact)`);
  if (lane === "publish_listing" && args.store === "apple" && !args.screenshots)
    throw new Error(
      "lane-approval: publish_listing must state its screenshot policy (--screenshots)",
    );
  const track =
    args.store === "apple"
      ? lane === "beta"
        ? "testflight"
        : "app-store"
      : (args.track ?? "internal");
  let binarySha256 = null;
  if (args.artifact) binarySha256 = hashFn(args.artifact);
  return {
    store: args.store,
    app: args.store === "apple" ? env.APPLE_APP_BUNDLE_ID : env.GOOGLE_PLAY_PACKAGE_NAME,
    account: accountIdentity(args.store, env),
    track,
    operation: op,
    binarySha256,
    bundleSha256:
      lane === "publish_listing"
        ? listingTreeHash({ spec, metadataRoot: args.metadataRoot, store: args.store, track })
        : null,
    versionCode: args.versionCode ?? null,
    appVersion: args.appVersion ?? null,
    rollout: args.rollout ?? null,
    screenshots: args.screenshots ?? null,
    locale: args.locale ?? null,
    groups: args.groups ?? null,
    changelogSha256: args.changelogSha256 ?? null,
  };
}

export function laneApproval({ args, spec, env = {}, releaseRoot, hashFn, now = new Date() }) {
  let manifest;
  try {
    manifest = buildManifest(laneFields({ args, spec, env, hashFn }), { now });
  } catch (e) {
    return { result: { cmd: "lane-approval", status: "bad_request", detail: e.message }, code: 1 };
  }
  writeManifest(releaseRoot, manifest);
  const gate = releaseGate(releaseRoot, manifest.id, { now, env });
  if (!gate.ok) return blocked(manifest, gate, "lane-approval");
  const spent = consumeApproval(releaseRoot, gate.token, { now });
  if (!spent.ok)
    return blocked(manifest, { ...spent, next: "ask for a new approval" }, "lane-approval");
  return {
    result: {
      cmd: "lane-approval",
      status: "approved",
      manifestId: manifest.id,
      key: spent.approval.key,
    },
    code: 0,
  };
}

export function laneOutcome({ args, releaseRoot, now = new Date() }) {
  if (!args.manifest || !args.key)
    return {
      result: {
        cmd: "lane-outcome",
        status: "bad_request",
        detail: "--manifest and --key are required",
      },
      code: 1,
    };
  const row = recordOutcome(
    releaseRoot,
    { manifestId: args.manifest, key: args.key },
    Number(args.exit),
    { now },
  );
  return { result: { cmd: "lane-outcome", status: "recorded", outcome: row.outcome }, code: 0 };
}

/** Parse `fastlane run google_play_track_version_codes` output → the version codes, or null. */
export function parseTrackVersionCodes(stdout) {
  const m = /Result:\s*\[([^\]]*)\]/.exec(String(stdout ?? ""));
  if (!m) return null;
  return m[1]
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
}

/**
 * `reconcile --manifest <id> [--observed landed|absent]`. `queryFn({ track, packageName })` returns
 * the version codes on a Play track (or null when it could not be read).
 */
export function reconcileCommand({ args, releaseRoot, queryFn, now = new Date() }) {
  const man = readManifest(releaseRoot, args.manifest);
  if (!man.ok)
    return { result: { cmd: "reconcile", status: "no_manifest", detail: man.reason }, code: 1 };
  const f = man.manifest.fields;
  let observed = args.observed ?? null;
  let source = observed ? "operator-observed" : null;
  if (!observed && f.store === "play" && f.versionCode && /^(binary|promote)/.test(f.operation)) {
    const codes = queryFn?.({ track: f.track, packageName: f.app }) ?? null;
    if (codes) {
      observed = codes.includes(Number(f.versionCode)) ? "landed" : "absent";
      source = `play-track:${f.track}`;
    }
  }
  if (!observed)
    return {
      result: {
        cmd: "reconcile",
        status: "observation_required",
        manifestId: man.manifest.id,
        manifest: manifestSummary(man.manifest),
        detail: "the store could not be queried for this operation",
        next: "look in the store console, then re-run with --observed landed|absent",
      },
      code: 1,
    };
  const rows = reconcile(releaseRoot, man.manifest.id, observed, { source, now });
  return {
    result: {
      cmd: "reconcile",
      status: rows.length ? "reconciled" : "nothing_to_reconcile",
      manifestId: man.manifest.id,
      observed,
      source,
      attempts: rows.map((r) => r.key),
      next:
        observed === "absent"
          ? "the change is not in the store — a retry needs a new typed approval"
          : "the change is in the store — nothing to resend",
    },
    code: 0,
  };
}
