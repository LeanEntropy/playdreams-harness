// Which release records belong to an app, and which one a promotion acts on. One project can hold
// several apps, and two of them can have the same version code, so a record counts for an app only when
// its app ID does not say otherwise.
import { statSync } from "node:fs";
import { sha256File } from "../release-verify-core.mjs";

/** False only when both app IDs are known and differ. An older record may have none. */
export const maybeSameApp = (recorded, wanted) => !recorded || !wanted || recorded === wanted;

const PLATFORM = { play: "android", apple: "ios" };

/** Every record of one version of an app, oldest first. With a `store`, only the builds for it. */
export const recordsOfVersion = (records, { versionCode, packageName, store }) =>
  versionCode == null
    ? []
    : records.filter(
        (r) =>
          Number(r?.versionCode) === Number(versionCode) &&
          (!r.platform || !PLATFORM[store] || r.platform === PLATFORM[store]) &&
          maybeSameApp(r.packageName, packageName),
      );

// The name decides: verify-manifest.mjs records every file it reads as an "aab".
const isBundle = (r) => /\.aab$/i.test(r.artifactPath ?? `.${r.artifactKind}`);

/**
 * The records of these that can be the build for Google Play. It takes AABs, so an APK of the same
 * version, made to install on a phone, is no second candidate. Without an AAB, all of them.
 */
export function forGooglePlay(version) {
  const bundles = version.filter(isBundle);
  return bundles.length ? bundles : version;
}

/**
 * An APK of the same version that was built after the AAB `chosen`: { apk, otherCommit }, or null when
 * there is none or it is from the same commit. `otherCommit` is false when a commit is not recorded.
 */
export function newerApk(version, chosen) {
  if (!isBundle(chosen)) return null;
  // By the file's own time: a later note on an old build puts its record last.
  const latest = new Map(version.filter((r) => !isBundle(r)).map((r) => [r.artifactHash, r]));
  const newer = [...latest.values()].filter(
    (r) =>
      !(Date.parse(r.mtime) <= Date.parse(chosen.mtime)) &&
      !(r.commit && r.commit === chosen.commit),
  );
  const other = newer.find((r) => r.commit && chosen.commit);
  const apk = other ?? newer.at(-1);
  return apk ? { apk, otherCommit: Boolean(other) } : null;
}

/** The hashes of the builds of this version that the harness itself uploaded to Google Play. */
function uploadedHashes(ledger, { versionCode, packageName }) {
  const done = new Set(
    ledger.filter((r) => r.kind === "result" && r.status === "uploaded").map((r) => r.id),
  );
  const appOf = (push) => /--package_name[ =]"?([\w.]+)/.exec(push.command ?? "")?.[1];
  const pushes = ledger.filter(
    (r) =>
      r.kind === "publish" &&
      r.store === "play" &&
      !r.dryRun &&
      done.has(r.id) &&
      r.artifact?.sha256 &&
      Number(r.artifact.versionCode) === Number(versionCode) &&
      maybeSameApp(appOf(r), packageName),
  );
  return new Set(pushes.map((r) => r.artifact.sha256));
}

/**
 * The record a promotion acts on: { record, notice? } or { status, reason }. `version` is recordsOfVersion's
 * answer. The order of the records says nothing about the store: a later note on an older build puts
 * that build last. So the recorded upload decides, and without one (an upload by hand or by a Fastfile
 * lane) there must be only one build to choose from (forGooglePlay), and the notice tells the person so.
 * The file at the recorded path must still be that build: the checks that follow read the file, so
 * another build there would vouch for this one. A missing file is left to those checks, which refuse it.
 */
export function promotionRecord(version, { versionCode, packageName, ledger = [] }) {
  const no = (status, reason) => ({ status, reason });
  const uploaded = uploadedHashes(ledger, { versionCode, packageName });
  const builds = uploaded.size
    ? uploaded
    : new Set(forGooglePlay(version).map((r) => r.artifactHash));
  if (builds.size > 1)
    return no(
      "ambiguous_build",
      `version code ${versionCode} belongs to ${builds.size} different builds, and ${
        uploaded.size ? "each has a recorded upload" : "no upload of it is recorded"
      }, so it is not clear which one is in the store. Promote it in the Play Console, or upload a new build with a higher version code`,
    );
  const record = version.findLast((r) => builds.has(r.artifactHash));
  if (!record)
    return no(
      "no_verified_record",
      version.length
        ? `the uploaded build with version code ${versionCode} has no release-verify record; the records are of another build`
        : `no release-verify record for versionCode ${versionCode}`,
    );
  const file = record.artifactPath;
  if (!file)
    return no(
      "record_no_artifact_path",
      `release-verify record for versionCode ${versionCode} has no artifactPath to re-verify`,
    );
  const there = statSync(file, { throwIfNoEntry: false });
  if (there?.isDirectory())
    return no("artifact_replaced", `${file} is a folder now. Put the original file back`);
  if (there && sha256File(file) !== record.artifactHash)
    return no(
      "artifact_replaced",
      `${file} is no longer the build with version code ${versionCode}: another build lies there now. Put the original file back, then promote again`,
    );
  if (uploaded.size) return { record };
  return {
    record,
    notice: `No upload of version code ${versionCode} is recorded here. The checks were made on ${file}. Make sure that it is the build in the store before you approve`,
  };
}
