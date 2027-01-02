// The version code of a release: versionCodeOffset + minutes since 1970 (decision D7). Google Play
// accepts only a higher code than any it has had, so a code never repeats and never goes down. The
// clock does that without a saved counter, which a fresh clone or another computer would not have.

import { basename } from "node:path";
import { readLedger } from "../publish-ledger.mjs";
import { readRecords } from "../release-verify-core.mjs";
import { listBuilds } from "./js-release-builds.mjs";
import { ReleaseConfigError } from "./js-release-config.mjs";
import { maybeSameApp } from "./release-records.mjs";

export const MAX_VERSION_CODE = 2_100_000_000; // Google Play's limit
const AHEAD_MIN = 60;
const YEAR_MIN = 365 * 24 * 60;
const refuse = (msg) => {
  throw new ReleaseConfigError(msg);
};
const whole = (n) => Number.isInteger(n) && n > 0;
const highest = (codes) => Math.max(0, ...codes.filter(whole));

/**
 * The highest codes on record for this app: in the store, and in builds made here or saved in
 * release.json. A push that does not say which app it was counts too: a gap in the numbers is
 * harmless, a code that was already used is not.
 */
export function knownCodes({ root, home, mobile }) {
  const records = readRecords(root);
  const appOf = (push) =>
    records.findLast((r) => r.artifactHash && r.artifactHash === push.artifact?.sha256)
      ?.packageName ?? /--package_name[ =]"?([\w.]+)/.exec(push.command ?? "")?.[1];
  const ofApp = (packageName) => maybeSameApp(packageName, mobile.appId);
  return {
    published: highest(
      readLedger(root)
        .filter((r) => r.kind === "publish" && !r.dryRun && r.store !== "apple")
        .filter((r) => ofApp(appOf(r)))
        .map((r) => Number(r.artifact?.versionCode)),
    ),
    made: highest([
      mobile.versionCodeLast,
      ...listBuilds(home, "android").map((d) => Number(basename(d).slice("android-".length))),
      ...records
        .filter((r) => r.engine === "capacitor" && ofApp(r.packageName))
        .map((r) => Number(r.versionCode)),
    ]),
  };
}

/** The code of the next release: always above every known one. Only Google Play's limit stops it. */
export function nextVersionCode({ offset, published, made, now = Date.now, warn = () => {} }) {
  const clock = offset + Math.floor(now() / 60_000);
  const newest = Math.max(made, published);
  const code = Math.max(clock, newest + 1);
  if (code > MAX_VERSION_CODE)
    refuse(`the version code would be ${code}, above Google Play's limit of ${MAX_VERSION_CODE}`);
  if (newest - clock > AHEAD_MIN)
    warn(
      `an earlier build has version code ${newest}, which is ahead of this computer's clock. Check the date and time`,
    );
  if (newest && code - newest > YEAR_MIN)
    warn(
      `the version code jumps from ${newest} to ${code}, and once published it can't go back. Check this computer's date and time, and the numbers under "mobile" in release.json`,
    );
  return code;
}

/** What an app's first signed release settles, in one line. The owner approves the upload itself. */
export const firstRelease = ({ code, appId }) =>
  `first release of ${appId}, with version code ${code}: it counts minutes, so later ones are higher by themselves. Once the app is published, neither the app ID nor a lower code can come back. If the app is already in the store, build again with --last-version-code <the highest code it has used>`;
