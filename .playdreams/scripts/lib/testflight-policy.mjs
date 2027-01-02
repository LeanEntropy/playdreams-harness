// External TestFlight policy — the one pure decision between "internal testers" (the default, always
// allowed) and "send this build to EXTERNAL testers" (Beta App Review, real people outside the team).
//
// External is reachable only when ALL of these hold:
//   1. the project opted in: `.playdreams/config.json` → "release": { "ios": { "testflightExternal": true } }
//      (exact boolean; `readReleaseConfig` turns anything else into false plus an error);
//   2. the operator typed the exact phrase `SEND TO EXTERNAL TESTERS` (case and spacing exact);
//   3. at least one tester group is named;
//   4. a PERSON has installed THIS build (bundle id + short version + build number) from TestFlight
//      and recorded it in `.playdreams/var/release/testflight-installs.json` — build 7 never
//      authorises build 8;
//   5. `preflight-ios` run with `--distribution external` is ready (no blockers — that is where the
//      ATT eyewitness record is enforced).
// The generated Fastfile's `beta` lane re-checks 1, 2, 3, 4 and 5 itself, so calling Fastlane directly
// cannot skip them either.
export const EXTERNAL_CONFIRM_PHRASE = "SEND TO EXTERNAL TESTERS";
export const EXTERNAL_CONFIG_KEY = "release.ios.testflightExternal";
export const INSTALL_RECORD = ".playdreams/var/release/testflight-installs.json";

const same = (a, b) => String(a ?? "").trim() !== "" && String(a).trim() === String(b ?? "").trim();

// The install record matching all three keys, or null.
export function installEvidenceFor(records, { bundleId, shortVersion, buildNumber }) {
  if (!Array.isArray(records)) return null;
  return (
    records.find(
      (r) =>
        r &&
        same(r.bundleId, bundleId) &&
        same(r.shortVersion, shortVersion) &&
        same(r.buildNumber, buildNumber),
    ) ?? null
  );
}

export function externalTestflightDecision({
  optedIn,
  external,
  confirm,
  groups,
  installEvidence,
  preflight,
}) {
  if (!external) return { allowed: true, mode: "internal", reason: "internal testers only" };
  const no = (reason) => ({ allowed: false, mode: "external", reason });
  if (optedIn !== true)
    return no(
      `external TestFlight is off for this project — opt in with "${EXTERNAL_CONFIG_KEY}": true in .playdreams/config.json (release.ios.testflightExternal)`,
    );
  if (confirm !== EXTERNAL_CONFIRM_PHRASE)
    return no(
      `external TestFlight needs the exact confirmation phrase "${EXTERNAL_CONFIRM_PHRASE}" (--confirm)`,
    );
  if (!Array.isArray(groups) || !groups.some((g) => String(g ?? "").trim()))
    return no("external TestFlight needs at least one tester group (--groups)");
  if (!installEvidence)
    return no(
      `no record that a person installed this exact build (bundle id, short version, build number) from TestFlight — record it with store-testflight.mjs --attest-install (${INSTALL_RECORD})`,
    );
  if (preflight?.ready !== true)
    return no(
      `preflight-ios --distribution external is not ready (${preflight ? preflight.blockers : "not run"} blocker(s)) — a missing or expired ATT record is one of them`,
    );
  return { allowed: true, mode: "external", reason: "all external TestFlight conditions hold" };
}
