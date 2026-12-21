import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractProfileXml,
  infoFindings,
  layoutFindings,
  parseArgs,
  plistArrayStrings,
  plistBool,
  plistDate,
  plistString,
  profileField,
  profileFindings,
} from "./verify-ipa.mjs";

const NOW = new Date("2026-08-15T00:00:00Z");
const FUTURE = "2027-01-01T00:00:00Z";
const PAST = "2026-01-01T00:00:00Z";

const profileXml = ({
  expiry = FUTURE,
  team = "ABCDE12345",
  getTaskAllow = false,
  appId = "ABCDE12345.dev.studio.game",
  name = "Studio App Store",
} = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Name</key><string>${name}</string>
  <key>UUID</key><string>11111111-2222-3333-4444-555555555555</string>
  <key>TeamIdentifier</key><array><string>${team}</string></array>
  <key>ExpirationDate</key><date>${expiry}</date>
  <key>Entitlements</key><dict>
    <key>application-identifier</key><string>${appId}</string>
    <key>get-task-allow</key><${getTaskAllow ? "true" : "false"}/>
  </dict>
</dict></plist>`;

const OK_INFO = {
  CFBundleIdentifier: "dev.studio.game",
  CFBundleShortVersionString: "1.2.0",
  CFBundleVersion: "7",
  CFBundleExecutable: "Game",
  MinimumOSVersion: "15.0",
  ITSAppUsesNonExemptEncryption: false,
  UIRequiredDeviceCapabilities: ["arm64"],
};

const ids = (findings, severity) =>
  findings.filter((f) => f.severity === severity).map((f) => f.id);

// ── the plist reader ─────────────────────────────────────────────────────────

test("the plist reader pulls each type, and distinguishes false from absent", () => {
  const xml = profileXml();
  assert.equal(plistString(xml, "Name"), "Studio App Store");
  assert.equal(plistDate(xml, "ExpirationDate"), FUTURE);
  assert.deepEqual(plistArrayStrings(xml, "TeamIdentifier"), ["ABCDE12345"]);
  assert.equal(plistBool(xml, "get-task-allow"), false);
  assert.equal(plistBool(xml, "no-such-key"), null, "absent must not read as false");
  assert.equal(plistString(xml, "no-such-key"), null);
});

test("extractProfileXml finds the plist inside a CMS/DER-wrapped profile", () => {
  const der = Buffer.concat([
    Buffer.from([0x30, 0x82, 0x0a, 0x0b, 0x00, 0xff]),
    Buffer.from(profileXml(), "utf8"),
    Buffer.from([0x00, 0x01, 0x02]),
  ]);
  const xml = extractProfileXml(der);
  assert.equal(plistString(xml, "Name"), "Studio App Store");
});

test("extractProfileXml returns null on a blob with no plist — and that BLOCKS", () => {
  assert.equal(extractProfileXml(Buffer.from([0, 1, 2, 3])), null);
  assert.deepEqual(ids(profileFindings(null, {}), "block"), ["profile-parse"]);
});

// ── bundle layout ────────────────────────────────────────────────────────────

const APP = "Payload/Game.app";
const okEntries = [
  `${APP}/Info.plist`,
  `${APP}/embedded.mobileprovision`,
  `${APP}/_CodeSignature/CodeResources`,
  `${APP}/Game.pck`,
  `${APP}/Game`,
];

test("layoutFindings accepts a well-formed bundle", () => {
  const r = layoutFindings(okEntries);
  assert.equal(r.appDir, APP);
  assert.deepEqual(r.findings, []);
});

test("layoutFindings blocks a non-.ipa and an ambiguous multi-app payload", () => {
  assert.deepEqual(ids(layoutFindings(["some/other.txt"]).findings, "block"), ["payload"]);
  const two = layoutFindings([`${APP}/Info.plist`, "Payload/Other.app/Info.plist"]);
  assert.equal(two.appDir, null);
  assert.match(two.findings[0].detail, /2 \.app bundles/);
});

test("layoutFindings blocks an unsigned bundle, an absent profile and an absent Info.plist", () => {
  const r = layoutFindings([`${APP}/Game`]);
  assert.deepEqual(ids(r.findings, "block").sort(), ["info-plist", "profile-absent", "unsigned"]);
});

test("a missing .pck is a WARNING, not a block — embedding the pack is legitimate", () => {
  const r = layoutFindings(okEntries.filter((e) => !e.endsWith(".pck")));
  assert.deepEqual(ids(r.findings, "block"), []);
  assert.deepEqual(ids(r.findings, "warn"), ["pck"]);
});

// ── Info.plist ───────────────────────────────────────────────────────────────

test("infoFindings passes a complete Info.plist against the expected bundle id", () => {
  assert.deepEqual(infoFindings(OK_INFO, { bundleId: "dev.studio.game" }), []);
});

test("a bundle-id mismatch BLOCKS, and no expected id is UNASSERTED — never a pass", () => {
  assert.deepEqual(ids(infoFindings(OK_INFO, { bundleId: "dev.other.game" }), "block"), [
    "bundle-id",
  ]);
  const noExpectation = infoFindings(OK_INFO, {});
  assert.deepEqual(ids(noExpectation, "block"), []);
  assert.deepEqual(ids(noExpectation, "unasserted"), ["bundle-id"]);
});

test("placeholder and empty version strings block", () => {
  assert.deepEqual(
    ids(
      infoFindings({ ...OK_INFO, CFBundleVersion: "" }, { bundleId: "dev.studio.game" }),
      "block",
    ),
    ["build-version"],
  );
  assert.deepEqual(
    ids(
      infoFindings(
        { ...OK_INFO, CFBundleShortVersionString: "0.0.0" },
        { bundleId: "dev.studio.game" },
      ),
      "block",
    ),
    ["short-version"],
  );
});

test("an undeclared export-compliance answer warns, because it stalls every TestFlight install", () => {
  const { ITSAppUsesNonExemptEncryption, ...rest } = OK_INFO;
  assert.equal(ITSAppUsesNonExemptEncryption, false);
  const f = infoFindings(rest, { bundleId: "dev.studio.game" });
  assert.deepEqual(ids(f, "block"), []);
  assert.deepEqual(ids(f, "warn"), ["encryption"]);
});

// ── the embedded provisioning profile ────────────────────────────────────────

test("profileFindings passes a valid distribution profile for the right team and app", () => {
  assert.deepEqual(
    profileFindings(profileXml(), { bundleId: "dev.studio.game", teamId: "ABCDE12345", now: NOW }),
    [],
  );
});

test("an EXPIRED profile blocks; one expiring soon only warns", () => {
  assert.deepEqual(
    ids(profileFindings(profileXml({ expiry: PAST }), { teamId: "ABCDE12345", now: NOW }), "block"),
    ["profile-expiry"],
  );
  const soon = profileFindings(profileXml({ expiry: "2026-08-20T00:00:00Z" }), {
    teamId: "ABCDE12345",
    now: NOW,
  });
  assert.deepEqual(ids(soon, "block"), []);
  assert.deepEqual(ids(soon, "warn"), ["profile-expiry"]);
});

test("get-task-allow=true BLOCKS — a development profile shipped as a release build", () => {
  const f = profileFindings(profileXml({ getTaskAllow: true }), {
    bundleId: "dev.studio.game",
    teamId: "ABCDE12345",
    now: NOW,
  });
  assert.deepEqual(ids(f, "block"), ["profile-development"]);
  assert.match(f[0].detail, /DEVELOPMENT profile/);
});

test("a wrong team blocks; no expected team is UNASSERTED", () => {
  assert.deepEqual(
    ids(profileFindings(profileXml(), { teamId: "ZZZZZ99999", now: NOW }), "block"),
    ["profile-team"],
  );
  assert.deepEqual(ids(profileFindings(profileXml(), { now: NOW }), "unasserted"), [
    "profile-team",
  ]);
});

test("application-identifier must cover the bundle id, wildcards included", () => {
  const exact = { bundleId: "dev.studio.game", teamId: "ABCDE12345", now: NOW };
  assert.deepEqual(ids(profileFindings(profileXml(), exact), "block"), []);
  assert.deepEqual(
    ids(profileFindings(profileXml({ appId: "ABCDE12345.dev.studio.*" }), exact), "block"),
    [],
  );
  assert.deepEqual(ids(profileFindings(profileXml({ appId: "ABCDE12345.*" }), exact), "block"), []);
  assert.deepEqual(
    ids(profileFindings(profileXml({ appId: "ABCDE12345.dev.other.game" }), exact), "block"),
    ["profile-appid"],
  );
});

// ── CLI surface ──────────────────────────────────────────────────────────────

test("parseArgs requires an artifact, rejects unknown flags, and takes the profile subcommand", () => {
  assert.equal(parseArgs(["--artifact", "a.ipa"]).command, "verify");
  assert.throws(() => parseArgs([]), /--artifact <path\.ipa> is required/);
  assert.throws(() => parseArgs(["--artifact", "a.ipa", "--p8"]), /unknown argument "--p8"/);
  const p = parseArgs(["profile", "--file", "x.mobileprovision", "--field", "uuid"]);
  assert.deepEqual([p.command, p.field], ["profile", "uuid"]);
  assert.throws(
    () => parseArgs(["profile", "--file", "x", "--field", "privatekey"]),
    /unknown --field/,
  );
  assert.throws(() => parseArgs(["profile"]), /--file <path\.mobileprovision> is required/);
});

test("profileField reads only the four declared fields", () => {
  const xml = profileXml();
  assert.equal(profileField(xml, "name"), "Studio App Store");
  assert.equal(profileField(xml, "team"), "ABCDE12345");
  assert.equal(profileField(xml, "uuid"), "11111111-2222-3333-4444-555555555555");
  assert.equal(profileField(xml, "expiry"), FUTURE);
  assert.throws(() => profileField(xml, "Entitlements"), /unknown profile field/);
});
