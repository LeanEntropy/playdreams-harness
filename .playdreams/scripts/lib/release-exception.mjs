// release-exception — which release requirements the user's exception covers. An exception names them:
// `requirements: ["launchSmoke"]` covers a check that was never made, and only that one. A check that was
// made and FAILED needs its own id, `launchSmoke:failed`; "was not made" never covers "failed".
// An exception written before this rule names nothing, so it covers nothing.

const named = (override) =>
  Array.isArray(override?.requirements)
    ? override.requirements.filter((id) => typeof id === "string")
    : null;

/** Does the exception cover this requirement in the state it is in? `failed` = the check ran and failed. */
export function exceptionCovers(override, id, { failed }) {
  return !!named(override)?.includes(failed ? `${id}:failed` : id);
}

/** The id an exception must name for this row. */
export const exceptionId = (id, failed) => (failed ? `${id}:failed` : id);

/** Plain words for an exception that names nothing, or null. */
export function oldExceptionNote(override, missing) {
  if (!override || named(override)) return null;
  const ids = missing.filter((m) => m.exceptionId).map((m) => `"${m.exceptionId}"`);
  if (!ids.length) return null;
  return (
    "the exception recorded for this build is from an older version and does not say which checks it " +
    `covers, so it covers none. To renew it, the user approves again and it is recorded with requirements: [${ids.join(", ")}]`
  );
}
