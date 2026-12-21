import assert from "node:assert/strict";
import { test } from "node:test";
import { iosFastfileContent } from "./store-deploy-fastfile-ios.mjs";

const F = iosFastfileContent();
const LANES = [
  "asc_auth",
  "verify_auth",
  "verify_listing",
  "screenshot_state",
  "repair_screenshots",
  "deploy",
  "publish_listing",
  "beta",
];

// One lane's text: the chunk after `lane :<name>` up to the next `lane :`.
function lane(name) {
  const hit = F.split("lane :").find((c) => c.startsWith(`${name} do`));
  assert.ok(hit, `lane :${name} is missing`);
  return hit;
}
const before = (text, a, b) => {
  const ia = text.indexOf(a);
  const ib = text.indexOf(b);
  assert.ok(ia >= 0, `missing ${a}`);
  assert.ok(ib >= 0, `missing ${b}`);
  assert.ok(ia < ib, `${a} must come before ${b}`);
};

test("every lane named in the contract is present", () => {
  for (const name of LANES) lane(name);
  assert.match(F, /private_lane :asc_auth do/);
  assert.match(F, /^platform :ios do$/m);
});

test("asc_auth reads APPLE_ASC_* names and names a missing variable", () => {
  const t = lane("asc_auth");
  for (const n of ["APPLE_ASC_KEY_ID", "APPLE_ASC_ISSUER_ID", "APPLE_ASC_KEY_P8_BASE64"])
    assert.ok(t.includes(n), n);
  assert.match(t, /is_key_content_base64: true/);
  assert.match(t, /key_filepath: ENV\["APPLE_ASC_KEY_P8"\]/);
  assert.match(t, /UI\.user_error!/);
});

test("verify_auth reads the app from App Store Connect and uploads nothing", () => {
  const t = lane("verify_auth");
  before(t, "asc_auth", "Spaceship::ConnectAPI::App.find(");
  assert.doesNotMatch(t, /upload_to_testflight|deliver\(|delete!/);
});

test("beta lane reads the opt-in from config and the phrase from env", () => {
  const t = lane("beta");
  for (const s of [
    "testflightExternal",
    "PLAYDREAMS_TESTFLIGHT_CONFIRM",
    "SEND TO EXTERNAL TESTERS",
    "distribute_only: true",
  ])
    assert.ok(t.includes(s), s);
});

test("external beta checks install evidence and runs the external preflight before distributing", () => {
  const t = lane("beta");
  assert.ok(t.indexOf("# EXTERNAL") > 0, "the external branch is marked");
  const ext = t.slice(t.indexOf("# EXTERNAL"));
  before(ext, "testflight-installs.json", "upload_to_testflight(");
  before(ext, "preflight-ios.mjs", "upload_to_testflight(");
  assert.match(ext, /"--distribution", "external"/);
});

test('beta lane parses external with to_s == "true"', () => {
  const t = lane("beta");
  assert.match(t, /o\[:external\]\.to_s == "true"/);
  assert.ok(!t.includes("o[:external] ?"), "a bare o[:external] ? treats the string false as true");
});

test("internal beta runs verify-ipa before upload_to_testflight", () => {
  const t = lane("beta");
  before(t, "verify-ipa.mjs", "upload_to_testflight(");
  assert.match(t, /distribute_external: false/);
  assert.match(t, /skip_waiting_for_build_processing: true/);
});

test("verify_listing calls verify_auth", () => {
  const t = lane("verify_listing");
  before(t, "verify_auth", "sh(");
  assert.match(t, /store-deploy\.mjs/);
  assert.match(t, /"validate", "--store", "apple"/);
});

test("repair deletes only identical-checksum duplicates", () => {
  const t = lane("repair_screenshots");
  assert.match(t, /source_file_checksum/);
  assert.match(t, /\[s\.file_name, s\.file_size, s\.source_file_checksum\]/);
  assert.ok(t.includes("same name and size, different content"));
  assert.match(t, /Naturally/);
  assert.doesNotMatch(t, /deliver\(|upload_/);
});

test("repair_screenshots asks for the person's typed approval before it authenticates", () => {
  const t = lane("repair_screenshots");
  before(t, "pd_with_release(:repair_screenshots", "asc_auth");
  assert.doesNotMatch(t, /o\[:confirm\]/);
});

test("screenshot_state contains no delete!", () => {
  const t = lane("screenshot_state");
  assert.ok(!t.includes("delete!"));
  assert.ok(!t.includes("reorder_screenshots"));
  assert.match(t, /Digest::MD5/);
});

test("publish_listing pins submit_for_review: false and edit_live: false", () => {
  const t = lane("publish_listing");
  for (const s of [
    "skip_binary_upload: true",
    "submit_for_review: false",
    "edit_live: false",
    "use_live_version: false",
    "sync_screenshots: false",
    "phased_release: false",
    "reset_ratings: false",
    "run_precheck_before_submit: false",
    "precheck_include_in_app_purchases: false",
    "screenshot_processing_timeout: 480",
  ])
    assert.ok(t.includes(s), s);
  before(t, "pd_with_release(:publish_listing", "deliver(");
  // The screenshot policy is decided ONCE, bound into the approval, and drives deliver's options.
  before(t, 'extra = ["--screenshots", shots]', "pd_with_release(:publish_listing, extra)");
  assert.match(t, /skip_screenshots: shots == "skip"/);
  assert.match(t, /overwrite_screenshots: shots == "replace"/);
  assert.doesNotMatch(t, /o\[:overwrite_screenshots\]\.to_s == "true",\n/);
});

test("deploy: ONE explicit absolute ipa is hashed for the approval AND handed to deliver", () => {
  const t = lane("deploy");
  assert.match(t, /UI\.user_error!\("ipa: is required/);
  assert.match(t, /ipa = File\.expand_path\(o\[:ipa\]\.to_s, ROOT\)/);
  before(
    t,
    'pd_with_release(o[:submit].to_s == "true" ? :deploy_submit : :deploy, ["--artifact", ipa])',
    "deliver(",
  );
  assert.match(t, /deliver\(\n\s+ipa: ipa,/, "deliver never discovers its own binary");
});

test("repair binds its locale; external beta binds its groups; tester notes are bound", () => {
  assert.match(lane("repair_screenshots"), /"--app-version", app_version, "--locale", locale\]/);
  const b = lane("beta");
  assert.match(b, /"--groups", groups\.join\(","\)\] \+ notes/);
  assert.match(b, /\["--artifact", ipa\] \+ notes/);
  assert.match(b, /"--changelog-sha256", Digest::SHA256\.hexdigest\(changelog\)/);
});

test("no legacy ASC_ secret names", () => {
  assert.doesNotMatch(F, /ENV(?:\.fetch)?\(\s*"ASC_/);
  assert.doesNotMatch(F, /ENV\["ASC_/);
});
