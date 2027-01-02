// newer-pack — the art check's answer for a game pack in a format newer than this harness can read.
// "Not checked" is its own answer: never a pass, and no judgement on the Godot version that wrote it.
// The user may still release ONE such file (newer-pack-allow.mjs record-unverified). The release record
// keeps that under the file's sha256, so a rebuild with other bytes needs a new yes. It is looked up only
// after the reader said "newer", so it can't cover a readable, damaged or missing pack.
// Only the user runs that command: hooks/self-unlock-guard.mjs denies the agent `record-unverified` and
// recordUnverifiedPack, as it does for closing a feature with --unverified. A guardrail, not a wall.
import { latestRecordFor, readRecords, sha256File } from "../release-verify-core.mjs";

const NEWER = "PCK_FORMAT_NEWER";

export const newerPackError = (version, newest) =>
  Object.assign(
    new Error(
      `not checked: unsupported pack format version ${version}: this harness reads up to ${newest} and never guesses a layout. The Godot version itself is fine; a newer harness may read it`,
    ),
    { code: NEWER },
  );

export const isNewerPack = (e) => e?.code === NEWER;

export const ALLOWED = "not checked, allowed by the user";

/** The user's yes in a release record, or null. It counts only for the file it was given for. */
export function allowedPack(record) {
  const a = record?.unreadPack;
  const mine = a?.status === ALLOWED && a.artifactHash === record.artifactHash;
  return mine && typeof a.reason === "string" && a.reason.trim() ? a : null;
}

export const howToAllow = (file) =>
  `Only the USER can allow this one file unchecked, in their own words, by typing: ! node .playdreams/scripts/newer-pack-allow.mjs record-unverified --artifact "${file}" --reason "<reason>"`;

function allowanceFor({ root, file, hash }) {
  try {
    return allowedPack(latestRecordFor(readRecords(root), hash ?? sha256File(file)));
  } catch {
    return null; // no file to hash: nothing was allowed
  }
}

/** binding "unreadable" is what release-policy.mjs reads as "not checked". Test tracks are not blocked. */
export function newerPackVerdict(e, trackClass, recordRef = {}) {
  const allowed = allowanceFor(recordRef);
  const production = trackClass === "production";
  const counts = {};
  for (const k of ["art", "approved", "unknown", "provisional", "restamp", "mismatch"])
    counts[k] = 0;
  return {
    policy: production ? "block" : "warn",
    trackClass,
    binding: "unreadable",
    ok: !production || !!allowed,
    notChecked: true,
    ...(allowed ? { allowedByUser: allowed } : {}),
    counts: { ...counts, unknownType: 0 },
    items: [{ reason: "pack-format-newer", detail: e.message }],
    reason: allowed
      ? `placeholder gate ${ALLOWED} ("${allowed.reason}"): ${e.message}`
      : `placeholder gate NOT CHECKED (${production ? "production needs a check" : `${trackClass} is not blocked`}): ${e.message}${production ? `. ${howToAllow(recordRef.file)}` : ""}`,
  };
}
