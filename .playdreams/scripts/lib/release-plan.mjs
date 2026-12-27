// release-plan — which build to ship, resolved from git and the records, never from prose. A field
// incident read "merge to build 35" as an export order; `store-deploy.mjs plan` reads build 35 off the
// release-verify records and the publish ledger instead, says where it already is and prints the one
// command that would move it — and uploads nothing. It is also the dry run the code path runs at
// feature end: plan + build-and-verify + the listing checklist, every error naming the next step and a
// missing listing item naming the Dani skill that produces it.

import { forGooglePlay, newerApk, promotionRecord, recordsOfVersion } from "./release-records.mjs";

// Which Dani skill produces a missing or failing checklist item.
export const LISTING_SKILLS = {
  field: "store-listing-authoring",
  asset: "store-image-production",
  claims: "store-listing-authoring",
};

/** The next step for one blocked checklist item. Pure. */
export function fixFor(item) {
  if (item?.kind === "runtime")
    return {
      key: item.key,
      next: "build and verify the binary: export-android.mjs --release, then the release gates and launch smoke (release-verify.json)",
    };
  const skill = LISTING_SKILLS[item?.kind];
  if (skill)
    return {
      key: item.key,
      skill,
      next: `run Dani's \`${skill}\` skill to produce ${item.key}${item.detail ? ` (${item.detail})` : ""}`,
    };
  return { key: item?.key, next: `resolve ${item?.key}: ${item?.detail ?? "see the checklist"}` };
}

/** One fix per blocked item of an evaluateChecklist result. Pure. */
export function listingFixes(result) {
  const blocked = new Set(result?.summary?.blocked ?? []);
  return (result?.items ?? []).filter((it) => blocked.has(it.key)).map(fixFor);
}

/** The build and track a free-text request names, if any. Never guesses a bare number. Pure. */
export function parseRequest(text) {
  const t = String(text ?? "");
  const b = /\b(?:build|version\s*code|versioncode|vc)\s*#?\s*(\d+)\b/i.exec(t);
  const k = /\b(internal|alpha|beta|closed|open|production|prod)\b/i.exec(t);
  return { build: b ? Number(b[1]) : null, track: k ? k[1].toLowerCase() : null };
}

/** Each versionCode the ledger saw land, with the tracks it landed on. Pure. */
export function landedTracks(ledger, versionCode, store = null) {
  const ok = new Set(
    ledger.filter((r) => r.kind === "result" && r.status === "uploaded").map((r) => r.id),
  );
  return [
    ...new Set(
      ledger
        .filter((r) => r.kind === "publish" && !r.dryRun && ok.has(r.id))
        .filter((r) => !store || !r.store || r.store === store)
        .filter((r) => Number(r.artifact?.versionCode ?? r.versionCode) === versionCode)
        .map((r) => r.track),
    ),
  ];
}

const fail = (status, detail, next) => ({ ok: false, status, detail, next });

/** The one build of these records whose file is still there unchanged; `many` when there are more. */
function uploadable(version, hashFn) {
  const found = new Map();
  for (const r of version) {
    try {
      if (r.artifactPath && hashFn(r.artifactPath) === r.artifactHash) found.set(r.artifactHash, r);
    } catch {
      /* gone: not a build that can be sent */
    }
  }
  return { record: [...found.values()].at(-1) ?? null, many: found.size > 1 ? found.size : 0 };
}

/**
 * Resolve the build to ship. `records` = release-verify records, `ledger` = publish-ledger rows,
 * `git` = { head, dirty }, `hashFn(path)` re-hashes the recorded artifact. A promotion acts on the
 * same build as `upload --version-code` (promotionRecord); an upload on the one whose file is there.
 */
export function resolveRelease({
  store = "play",
  request,
  build,
  track,
  records,
  ledger,
  git,
  hashFn,
  packageName = null,
}) {
  const asked = parseRequest(request);
  const want = build != null ? Number(build) : asked.build;
  const target = track ?? asked.track ?? "internal";
  const ofApp = (r) =>
    recordsOfVersion([r], { versionCode: r?.versionCode, packageName, store })[0];
  const withCode = records.filter((r) => Number.isFinite(Number(r?.versionCode)) && ofApp(r));
  if (!withCode.length && want == null)
    return fail(
      "no_verified_build",
      "no release-verify record carries a versionCode",
      "build and verify one first: export-android.mjs --release, then the release gates (this tool never exports)",
    );
  const code = want ?? Math.max(...withCode.map((r) => Number(r.versionCode)));
  const version = withCode.filter((r) => Number(r.versionCode) === code);
  const onTracks = landedTracks(ledger, code, store);
  const base = { store, build: code, git, onTracks, target, request: request ?? null };
  if (!version.length && !onTracks.length)
    return fail(
      "unknown_build",
      `no build ${code} in the release-verify records or the publish ledger`,
      `build and verify versionCode ${code} first (export-android.mjs --release, then the release gates) — a request naming a build is never an export order`,
    );
  if (onTracks.includes(target))
    return {
      ok: true,
      ...base,
      action: "none",
      next: `build ${code} is already on ${target} — nothing to send`,
    };
  if (onTracks.length) {
    if (String(target).toLowerCase() === "internal")
      return fail(
        "promote_bad_track",
        `build ${code} is already on ${onTracks.join(", ")}; promotion targets closed|open|production`,
        "name a closed, open or production track",
      );
    const chosen = promotionRecord(version, { versionCode: code, packageName, ledger });
    if (!chosen.record)
      return fail(
        chosen.status,
        chosen.reason,
        "nothing was sent; `upload` refuses it the same way",
      );
    return {
      ok: true,
      ...base,
      action: "promote",
      notice: chosen.notice,
      command: `node .playdreams/scripts/store-deploy.mjs upload --store ${store} --version-code ${code} --track ${target}`,
      next: "run `store-deploy.mjs plan --dry-run` checks below, then the command; the person approves the manifest it prints",
    };
  }
  const candidates = store === "play" ? forGooglePlay(version) : version;
  const { record, many } = uploadable(candidates, hashFn);
  if (many)
    return fail(
      "ambiguous_build",
      `${many} different builds have version code ${code}, and none has a recorded upload`,
      "name the file yourself: store-deploy.mjs upload --artifact <file>",
    );
  const rec = record ?? candidates.at(-1);
  if (!rec.artifactPath)
    return fail(
      "record_no_artifact_path",
      `the record for build ${code} names no artifact`,
      "re-run the release gates on the built .aab",
    );
  let now = null;
  try {
    now = hashFn(rec.artifactPath);
  } catch {
    now = null;
  }
  if (now !== rec.artifactHash)
    return fail(
      "artifact_changed",
      `${rec.artifactPath} ${now ? "changed since" : "is gone since"} build ${code} was verified`,
      "rebuild or restore the verified .aab, then re-run the release gates",
    );
  const newer = store === "play" ? newerApk(version, rec) : null;
  if (newer?.otherCommit)
    return fail(
      "ambiguous_build",
      `${newer.apk.artifactPath} has version code ${code} too, is newer than ${rec.artifactPath} and was built from another commit, so the AAB can be out of date`,
      "build the AAB again from the commit you want to ship, then plan again. To send the old one on purpose, name it: store-deploy.mjs upload --artifact <file>",
    );
  return {
    ok: true,
    ...base,
    action: "upload",
    notice: newer
      ? `There is a newer APK with version code ${code}: ${newer.apk.artifactPath}. It is not known whether both were built from the same commit. If the game changed in between, build the AAB again first`
      : undefined,
    artifact: rec.artifactPath,
    command: `node .playdreams/scripts/store-deploy.mjs upload --store ${store} --artifact ${rec.artifactPath} --track ${target}`,
    next: "run the command; the person approves the manifest it prints",
  };
}

/**
 * `store-deploy.mjs plan`: resolve, then (the dry run) check the build against the target track's
 * release gate and the listing checklist. Every dependency is injected; nothing here uploads.
 */
export function releasePlanCommand({ args, env = {}, deps }) {
  const store = args.store ?? "play";
  const plan = resolveRelease({
    store,
    packageName:
      (store === "apple" ? env.APPLE_APP_BUNDLE_ID : env.GOOGLE_PLAY_PACKAGE_NAME) ?? null,
    request: args.request,
    build: args.build,
    track: args.track === "internal" && !args.trackGiven ? null : args.track,
    records: deps.readRecords(),
    ledger: deps.readLedger(),
    git: deps.git(),
    hashFn: deps.hashFn,
  });
  if (!plan.ok) return { result: { cmd: "plan", ...plan, uploaded: false }, code: 1 };
  const checks = {};
  if (plan.action === "upload") {
    const v = deps.verify({ artifact: plan.artifact, track: plan.target });
    checks.buildAndVerify = { ok: v.ok, detail: v.reason ?? null };
  }
  const listing = deps.checklist();
  const fixes = listingFixes(listing);
  checks.listing = { ok: fixes.length === 0, fixes };
  const ok = Object.values(checks).every((c) => c.ok);
  const next = ok
    ? plan.next
    : [
        checks.buildAndVerify?.ok === false
          ? `build and verify: ${checks.buildAndVerify.detail}`
          : null,
        ...fixes.map((f) => f.next),
      ]
        .filter(Boolean)
        .join("; ");
  return {
    result: { cmd: "plan", ...plan, ready: ok, checks, next, uploaded: false },
    code: ok ? 0 : 1,
  };
}
