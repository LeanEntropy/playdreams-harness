// release-commands — the approval half of every uploader, as functions store-deploy.mjs calls and
// answers in its JSON contract (each returns { result, code }; nothing here exits or prints):
//   authorizeUpload  — `upload`: write the manifest, gate it (lib/release-gate.mjs), spend the approval.
//   laneApproval     — `lane-approval`: the same for a generated Fastfile lane, which shells out to it
//                      before it touches the store (replaces the agent-passable `confirm:yes`).
//   laneOutcome      — `lane-outcome`: the lane reports how its push ended.
//   reconcileCommand — `reconcile`: what the store holds after an unknown outcome. A Play binary or
//                      promotion is looked up on the track (fastlane google_play_track_version_codes);
//                      anything else takes `--observed landed|absent` from whoever looked.

import { resolve } from "node:path";
import { readRecords } from "../release-verify-core.mjs";
import { verifyIpa } from "../verify-ipa.mjs";
import { jsUploadRefusal } from "./js-upload-rule.mjs";
import { storeInfoHash } from "./release-apple-tool.mjs";
import { consumeApproval, reconcile, recordOutcome, releaseGate } from "./release-gate.mjs";
import {
  buildManifest,
  manifestSummary,
  readManifest,
  writeManifest,
} from "./release-manifest.mjs";
import { recordsOfVersion } from "./release-records.mjs";
import { approvedCopy, cleanCopies, dropCopy, sameHash } from "./release-send.mjs";
import { accountIdentity, accountNamed, listingTreeHash } from "./release-upload.mjs";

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

/**
 * Write + gate + consume for one upload. `file` is the app it sends and `listing` its texts: the
 * answer's `copy` is what to send instead and where (lib/release-send.mjs); a lane without an app needs
 * none. The caller drops it with the approval's key.
 * → { ok: true, approval, copy } | { ok: false, result, code }.
 */
export function authorizeUpload(o) {
  const { releaseRoot, manifest, file, listing, env = {}, now = new Date(), cmd = "upload" } = o;
  const { pid = process.pid } = o;
  const no = (why) => ({ ok: false, ...blocked(manifest, why, cmd) });
  writeManifest(releaseRoot, manifest);
  for (const text of cleanCopies(releaseRoot)) console.error(text);
  const gate = releaseGate(releaseRoot, manifest.id, { now, env });
  if (!gate.ok) return no(gate);
  const { key } = gate.token;
  const root = releaseRoot;
  const { binarySha256: sha256, storeInfoSha256: storeInfo } = manifest.fields;
  const send = { file, sha256, storeInfo, listing, key, root, pid };
  const copy = file || cmd === "upload" ? approvedCopy(send) : null;
  if (copy && !copy.ok) return no(copy);
  const spent = consumeApproval(releaseRoot, gate.token, { now });
  if (spent.ok) return { ok: true, approval: spent.approval, copy };
  if (copy) dropCopy(key, { root });
  return no({ ...spent, next: "ask for a new approval" });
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
  return {
    store: args.store,
    app: args.store === "apple" ? env.APPLE_APP_BUNDLE_ID : env.GOOGLE_PLAY_PACKAGE_NAME,
    account: accountIdentity(args.store, env),
    track,
    operation: op,
    binarySha256: args.artifact ? hashFn(args.artifact) : null,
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
    storeInfoSha256: storeInfoHash(args.artifact, { hashFn }),
  };
}

/**
 * TestFlight's own check. iOS has no launch smoke and no device check before TestFlight, because
 * TestFlight is how a build gets onto a phone (_ios-export.md), so the finished .ipa is what can be
 * judged here. The hash is taken before and after: the verdict is about exactly those bytes.
 */
const ipaCheck = (env, hashFn) => (o) => {
  const artifactHash = hashFn(o.artifactPath);
  const ids = { bundleId: env.APPLE_APP_BUNDLE_ID, teamId: env.APPLE_TEAM_ID };
  const { ok, findings } = verifyIpa(o.artifactPath, ids);
  const bad = findings.filter((f) => f.severity === "block").map((f) => f.detail ?? f.message);
  const same = sameHash(hashFn(o.artifactPath), artifactHash);
  return {
    ok: ok && same,
    reason: same ? `verify-ipa: ${bad.join("; ") || "passed"}` : "the file changed meanwhile",
    record: { artifactHash },
  };
};

/** The checks of `store-deploy upload`, on the file a lane sends. → null | { status, detail, next? } */
function laneFileRefusal({ args, env, hashFn, planFn, manifest }) {
  const { store, artifact, project: root, lane } = args;
  const beta = lane === "beta";
  const plan = planFn({
    store,
    track: args.track ?? "internal",
    artifact,
    testflight: beta,
    root,
    env,
    ...(beta ? { verifyFn: ipaCheck(env, hashFn) } : {}),
  });
  if (!plan.ok) return { status: plan.status ?? "blocked", detail: plan.reason };
  if (!sameHash(plan.verify?.record?.artifactHash, manifest.fields.binarySha256))
    return {
      status: "artifact_changed",
      detail: `${artifact} changed while it was checked`,
      next: "run the lane again",
    };
  if (args.sendsCopy) return null;
  return {
    status: "outdated_fastfile",
    detail: "this fastlane/Fastfile would send the file in the project, not the approved copy",
    next: `move fastlane/Fastfile away, run store-deploy.mjs init --store ${store}, and copy your own changes into the new one`,
  };
}

/**
 * `planFn` is store-deploy's resolveUploadPlan, handed in because store-deploy imports this file.
 * `settings` (fastlaneSettings, lib/release-args.mjs) and `note` are shown before the approval.
 */
export function laneApproval(o) {
  const { args, spec, env = {}, releaseRoot, hashFn, planFn, settings, note, now = new Date() } = o;
  let manifest;
  try {
    const { artifact: file, versionCode, project } = args;
    const records = project ? readRecords(project) : [];
    const packageName =
      args.store === "apple" ? env.APPLE_APP_BUNDLE_ID : env.GOOGLE_PLAY_PACKAGE_NAME;
    const version = recordsOfVersion(records, { versionCode, packageName, store: args.store });
    const jsGame = jsUploadRefusal({ file, version, records });
    if (jsGame)
      return { result: { cmd: "lane-approval", status: "js_game", detail: jsGame }, code: 1 };
    manifest = buildManifest(laneFields({ args, spec, env, hashFn }), { now });
    const no = file && laneFileRefusal({ args, env, hashFn, planFn, manifest });
    if (no) return { result: { cmd: "lane-approval", ...no }, code: 1 };
  } catch (e) {
    return { result: { cmd: "lane-approval", status: "bad_request", detail: e.message }, code: 1 };
  }
  const auth = authorizeUpload({
    ...{ releaseRoot, manifest, file: args.artifact, env, now, cmd: "lane-approval" },
    pid: Number(args.pid) || null, // the lane's: this command ends before the lane sends
  });
  // A lane runs in the project's own Fastfile, with its own settings, so the approval can't cover those.
  if (!auth.ok) {
    const shop = args.store === "apple" ? "App Store Connect" : "Google Play";
    const who = accountNamed(manifest.fields.account)
      ? ""
      : `. No ${shop} account is named, because its key is not set up or can't be read: your fastlane settings choose it`;
    const found = settings ? `. These can change what is sent: ${settings}` : "";
    // The lane prints only this text, so what is approved stands in it.
    const detail = `${auth.result.manifest}: ${auth.result.detail}. This covers the app, the file and the options named here; your Fastfile and your fastlane settings decide the rest${who}${found}${note ? `. ${note}` : ""}`;
    return { result: { ...auth.result, detail }, code: auth.code };
  }
  return {
    result: {
      cmd: "lane-approval",
      status: "approved",
      manifestId: manifest.id,
      key: auth.approval.key,
      app: manifest.fields.app,
      account: manifest.fields.account,
      // Where the approved account's key lies, never what is in it.
      ...(args.store === "play" && accountNamed(manifest.fields.account)
        ? { accountFile: resolve(env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON) }
        : {}),
      ...(auth.copy ? { artifact: auth.copy.path, home: auth.copy.home } : {}),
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
  const left = dropCopy(args.key, { root: releaseRoot });
  const result = { cmd: "lane-outcome", status: "recorded", outcome: row.outcome };
  return { result: left ? { ...result, warning: left } : result, code: 0 };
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
  const cleaned = cleanCopies(releaseRoot);
  const copies = cleaned.length ? { copies: cleaned } : {};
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
        ...copies,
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
      ...copies,
      next:
        observed === "absent"
          ? "the change is not in the store — a retry needs a new typed approval"
          : "the change is in the store — nothing to resend",
    },
    code: 0,
  };
}
