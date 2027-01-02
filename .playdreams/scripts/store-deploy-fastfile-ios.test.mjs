import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "./lib/env-child.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { INSTALL_RECORD } from "./lib/testflight-policy.mjs";
import { fastfileContent } from "./store-deploy.mjs";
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

test("deploy: ONE explicit absolute ipa is hashed for the approval, and deliver gets the copy of it", () => {
  const t = lane("deploy");
  assert.match(t, /UI\.user_error!\("ipa: is required/);
  assert.match(t, /ipa = File\.expand_path\(o\[:ipa\]\.to_s, ROOT\)/);
  before(
    t,
    'pd_with_release(o[:submit].to_s == "true" ? :deploy_submit : :deploy, ["--artifact", ipa])',
    "deliver(",
  );
  assert.match(t, /deliver\(\n\s+ipa: approved,/, "deliver never discovers its own binary");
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

// The lanes in real Ruby. `sh` answers as an approved lane-approval; nothing reaches Apple.
const LANES_RB = `
require "json"
module UI
  def self.important(m); end
  def self.user_error!(m); STDERR.puts m; exit 3; end
end
module FastlaneCore; module Helper; def self.mac?; ENV["ON_MAC"] == "1"; end; end; end
module Fastlane; VERSION = "2.237.0"; end
LANES = {}
def platform(_); yield; end
def desc(_); end
def lane(name, &b); LANES[name] = b; end
def private_lane(name, &b); define_method(name, &b); end
def app_store_connect_api_key(**o); $p8 = o[:key_filepath]; { key_id: o[:key_id] }; end
def sh(*a, **)
  return "" unless a.include?("lane-approval")
  $asked = a
  JSON.generate({ status: "approved", app: "com.approved.app", account: ENV["ACCOUNT"] || "asc:i/k", artifact: ENV["COPY"], home: ENV["PLAIN_HOME"], manifestId: "m", key: "k" })
end
def deliver(**o)
  if o[:ipa]
    # As fastlane 2.237.0 does on Windows: the key goes into the home folder, which is then deleted.
    keys = File.join(Dir.home, ".appstoreconnect/private_keys")
    FileUtils.mkdir_p(keys)
    File.write(File.join(keys, "AuthKey_k.p8"), "x")
    raise "the tool stopped" if ENV["FAIL"]
    FileUtils.rm_rf(keys)
  end
  own = { home: ENV["HOME"], profile: ENV["USERPROFILE"], java: ENV["JAVA_TOOL_OPTIONS"], java2: ENV["_JAVA_OPTIONS"], java3: ENV["JDK_JAVA_OPTIONS"], p8: $p8 }
  puts JSON.generate({ asked: $asked, sent: o, own: own })
end
alias upload_to_testflight deliver
eval(File.read(ARGV[0]), TOPLEVEL_BINDING, ARGV[0])
begin
  LANES[ARGV[1].to_sym].call(JSON.parse(ARGV[2]).transform_keys(&:to_sym))
ensure
  File.write("after", JSON.generate([ENV["HOME"], ENV["USERPROFILE"], ENV["JAVA_TOOL_OPTIONS"], ENV["APPLE_ASC_KEY_P8"]]))
end
`;
const RUBY = spawnSync("ruby", ["-v"], { encoding: "utf8" }).status === 0;
// Linux without a UTF-8 locale, on every computer: Ruby then reads a file as US-ASCII.
const C_LOCALE = { RUBYOPT: "-E US-ASCII" };

test("the generated Fastfiles are plain ASCII, so Ruby reads them in any locale", () => {
  for (const [name, text] of Object.entries({ apple: F, play: fastfileContent("play") }))
    assert.deepEqual(
      text.split("\n").filter((l) => /[^\x20-\x7e]/.test(l)),
      [],
      name,
    );
});

test("an external beta reads names with accents in the project's files, in any locale", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const env = { PLAYDREAMS_TESTFLIGHT_CONFIRM: "SEND TO EXTERNAL TESTERS" };
  const files = {
    "config.json": { name: "Caf\u00e9", release: { ios: { testflightExternal: true } } },
    "testflight-installs.json": [
      { who: "Zo\u00eb", bundleId: "com.other.app", shortVersion: "1.0", buildNumber: "7" },
    ],
  };
  const options = { external: true, groups: "a", build_number: "7", app_version: "1.0" };
  const r = runLane("beta", options, env, files);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).sent.distribute_external, true);
});

/** One lane in a project of its own; the approved copy and the person's home folder lie beside it. */
function runLane(name, options, more = {}, files = {}) {
  const root = makeTempDir("ios-lane-");
  mkdirSync(join(root, "fastlane"));
  for (const [f, text] of [
    ["fastlane/Fastfile", F],
    ["run.rb", LANES_RB],
    ["g.ipa", "an iPhone app"],
  ])
    writeFileSync(join(root, f), text);
  for (const [f, json] of Object.entries(files)) {
    const at = f === "config.json" ? join(root, ".playdreams", f) : join(root, INSTALL_RECORD);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, JSON.stringify(json));
  }
  const home = join(root, "me");
  const keys = join(home, ".appstoreconnect/private_keys");
  mkdirSync(keys, { recursive: true });
  writeFileSync(join(keys, "AuthKey_MINE.p8"), "mine");
  const copy = join(root, "copy/copy.ipa");
  mkdirSync(dirname(copy));
  const env = spawnEnvForTests({ APPLE_APP_BUNDLE_ID: "com.other.app", APPLE_TEAM_ID: "T" });
  Object.assign(env, { APPLE_ASC_KEY_ID: "k", APPLE_ASC_ISSUER_ID: "i", APPLE_ASC_KEY_P8: "p" });
  Object.assign(env, { HOME: home, USERPROFILE: home, TEMP: root, TMP: root, TMPDIR: root });
  Object.assign(env, { COPY: copy, ...C_LOCALE, ...more });
  const args = ["run.rb", join(root, "fastlane/Fastfile"), name, JSON.stringify(options)];
  const keepEnv = Object.keys(env).filter((k) => k.startsWith("APPLE_"));
  const r = spawnSync("ruby", args, { cwd: root, env, keepEnv, encoding: "utf8" });
  return { ...r, root, home, keys, copy, env };
}

const CLOSED = { automatic_release: false, phased_release: false, reject_if_possible: false };
for (const [name, options, asked, sent] of [
  ["deploy", { ipa: "g.ipa", submit: true }, ["deploy_submit"], { submit_for_review: true }],
  ["deploy", { ipa: "g.ipa" }, ["deploy"], { submit_for_review: false, ...CLOSED }],
  [
    "beta",
    { ipa: "g.ipa" },
    ["beta"],
    { distribute_external: false, submit_beta_review: false, distribute_only: false },
  ],
  [
    "publish_listing",
    { app_version: "2.0", overwrite_screenshots: "true" },
    ["publish_listing", "replace", "2.0"],
    { submit_for_review: false, overwrite_screenshots: true, app_version: "2.0", ...CLOSED },
  ],
])
  test(`lane ${name} ${JSON.stringify(options)}: Apple gets the approved app, file and options`, {
    skip: !RUBY && "ruby is not installed",
  }, () => {
    const r = runLane(name, options);
    assert.equal(r.status, 0, r.stderr);
    const no = runLane(name, options, { ACCOUNT: "asc:i/other" });
    assert.equal(no.status, 3, "another key than the approved one is refused");
    assert.match(no.stderr, /not the key that was approved/);
    const got = JSON.parse(r.stdout);
    for (const a of asked) assert.ok(got.asked.includes(a), a);
    assert.deepEqual(got.sent.api_key, { key_id: "k" }, "the sign-in is stated");
    const file = options.ipa ? { ipa: r.copy } : { skip_binary_upload: true };
    for (const [k, v] of Object.entries({ app_identifier: "com.approved.app", ...file, ...sent }))
      assert.equal(got.sent[k], v, k);
  });

const CI = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "1" };
Object.assign(CI, { GITHUB_ACTOR: "dana", PLAYDREAMS_RELEASE_ENVIRONMENT: "store-release" });
for (const [title, lane, more] of [
  ["deploy", "deploy", {}],
  ["beta", "beta", {}],
  ["beta, when Apple's tool stops", "beta", { FAIL: "1" }],
  ["beta in GitHub Actions", "beta", CI],
])
  test(`${title}: without a Mac, the person's key folder stays and our key does not`, {
    skip: !RUBY && "ruby is not installed",
  }, () => {
    const r = runLane(lane, { ipa: "g.ipa" }, { APPLE_ASC_KEY_P8: "~/k.p8", ...more });
    assert.equal(r.status, more.FAIL ? 1 : 0, r.stderr);
    assert.deepEqual(readdirSync(r.keys), ["AuthKey_MINE.p8"]);
    const p8 = r.env.APPLE_ASC_KEY_P8;
    assert.deepEqual(JSON.parse(readFileSync(join(r.root, "after"), "utf8")), [
      ...[r.home, r.home, null, p8],
    ]);
    assert.deepEqual(readdirSync(join(r.root, "copy")), [], "the private home folder is gone");
    const left = readdirSync(r.root).filter((n) => n.startsWith("pd-home-"));
    assert.deepEqual(left, []);
    if (more.FAIL) return;
    const { asked, own } = JSON.parse(r.stdout);
    assert.notEqual(own.home, r.home);
    assert.equal(own.profile, own.home);
    assert.equal(own.java, `"-Duser.home=${own.home}"`);
    assert.equal(
      own.p8,
      `${r.home.replaceAll("\\", "/")}/k.p8`,
      "~ still means the person's folder",
    );
    if (more === CI) return;
    assert.equal(asked[asked.indexOf("--private-home") + 1], "2.237.0");
    assert.equal(own.home, `${dirname(r.copy).replaceAll("\\", "/")}/home`);
  });

test("a lane uses the plain path for the home folder, and no Java setting of the person wins over it", {
  skip: !RUBY && "ruby is not installed",
}, () => {
  const plain = `${makeTempDir("plain-").replaceAll("\\", "/")}/home`;
  const mine = "-Duser.home=C:/other";
  const java = { JAVA_TOOL_OPTIONS: "-Dproxy=p", _JAVA_OPTIONS: mine, JDK_JAVA_OPTIONS: "-Dx=1" };
  const { own } = JSON.parse(
    runLane("beta", { ipa: "g.ipa" }, { PLAIN_HOME: plain, ...java }).stdout,
  );
  assert.equal(own.home, plain);
  assert.equal(own.java, `-Dproxy=p "-Duser.home=${plain}"`);
  assert.equal(own.java2, `${mine} "-Duser.home=${plain}"`);
  assert.equal(own.java3, "-Dx=1");
});

test("on a Mac, the lanes keep the home folder", { skip: !RUBY && "ruby is not installed" }, () => {
  const r = runLane("beta", { ipa: "g.ipa" }, { ON_MAC: "1" });
  assert.equal(JSON.parse(r.stdout).own.home, r.home);
  assert.equal(
    existsSync(r.keys),
    false,
    "the stand-in deletes it; the real one does not on a Mac",
  );
});
