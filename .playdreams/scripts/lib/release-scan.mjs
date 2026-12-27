// The secret scan for release files: output-scan.mjs's folder scan, plus every entry of a ZIP (AAB,
// APK). Same rules and limits: whatever the extension, and anything unread is a failure.
import { listAabEntries, readAabEntriesBytes } from "../audit-package-io.mjs";
import { matcher, verdictOf } from "./output-scan.mjs";

export { releaseSecrets, scanFolder, scanLine } from "./output-scan.mjs";

/**
 * Scan every entry of a ZIP file (AAB or APK). Same result shape as scanFolder. Only an EMPTY entry
 * named like a folder is left out: a name ending in "/" does not stop an entry from holding data.
 * `of` comes from the archive's own listing.
 */
export function scanZip({ file, secrets }) {
  const findings = [];
  const problems = [];
  const match = matcher(secrets, findings);
  let entries = [];
  let of = 0;
  try {
    const all = readAabEntriesBytes(file, { match: () => true });
    entries = all.filter((e) => e.bytes.length || !e.name.endsWith("/"));
    of = listAabEntries(file).length - (all.length - entries.length);
    if (!entries.length) problems.push("the file has no entries to check");
  } catch (e) {
    problems.push(`cannot read the file (${e.message})`);
  }
  for (const { name, bytes } of entries) match(name, bytes);
  return verdictOf({ secrets, findings, problems, scanned: entries.length, of });
}
