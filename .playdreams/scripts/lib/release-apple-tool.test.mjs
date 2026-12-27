// Sending an iPhone app without a Mac (lib/release-apple-tool.mjs). No home folder of a person, no key.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  appleSendNotice,
  fastlaneVersion,
  plainPath,
  storeInfoHash,
  withPrivateHome,
} from "./release-apple-tool.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const put = (file, body = "x") => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return file;
};
const KEYS = ".appstoreconnect/private_keys";

/** An app with everything that Apple's tool needs, on Windows. */
function ready() {
  const root = makeTempDir("apple-");
  const ipa = put(join(root, "game.ipa"));
  put(join(root, "AppStoreInfo.plist"));
  const itms = dirname(put(join(root, "itms/iTMSTransporter.cmd")));
  const env = { HOME: join(root, "a"), USERPROFILE: join(root, "b") };
  env.FASTLANE_ITUNES_TRANSPORTER_PATH = itms;
  return { root, ipa, env, version: "2.237.0", privateHome: true, platform: "win32" };
}

test("AppStoreInfo.plist counts only beside an .ipa, and not on a Mac", () => {
  const { root, ipa, platform } = ready();
  assert.match(storeInfoHash(ipa, { platform }), /[0-9a-f]{64}$/);
  assert.equal(storeInfoHash(ipa, { platform: "darwin" }), null);
  assert.equal(storeInfoHash(join(root, "game.aab"), { platform }), null);
  assert.equal(storeInfoHash(join(root, "itms/game.ipa"), { platform }), null);
  assert.equal(storeInfoHash(undefined, { platform }), null);
});

test("the notice says that this way is untested, and names only what is missing", () => {
  const o = ready();
  const text = appleSendNotice(o);
  assert.match(text, /never tested this with a real upload\. A Mac or GitHub/);
  assert.match(text, /On Windows, fastlane hangs/);
  assert.doesNotMatch(appleSendNotice({ ...o, platform: "linux" }), /On Windows/);
  assert.doesNotMatch(text, /likely to fail|WARNING/);
  assert.equal(appleSendNotice({ ...o, platform: "darwin" }), "");
  assert.equal(appleSendNotice({ ...o, ipa: undefined }), "");
  assert.equal(appleSendNotice({ ...o, ipa: "game.aab" }), "");

  const bare = appleSendNotice({
    ...o,
    ipa: join(o.root, "other/game.ipa"),
    env: {},
    version: null,
  });
  assert.match(
    bare,
    /likely to fail: AppStoreInfo\.plist is not beside game\.ipa.*--generate_appst/,
  );
  assert.match(bare, /Transporter was not found.*FASTLANE_ITUNES_TRANSPORTER_PATH/);
  assert.match(bare, /version is unknown/);
  for (const version of ["2.227.0", "2.229.9"])
    assert.match(appleSendNotice({ ...o, version }), /2\.230\.0 and newer do.*bundle install/);
  assert.doesNotMatch(appleSendNotice({ ...o, version: "2.230.0" }), /likely to fail/);
});

test("key folders at risk are named, of HOME and of USERPROFILE, only where they are at risk", () => {
  const o = ready();
  const open = { ...o, privateHome: false };
  assert.doesNotMatch(appleSendNotice(open), /WARNING/, "there is no key folder");
  const [a, b] = ["a", "b"].map((h) => join(o.root, h, KEYS));
  mkdirSync(b, { recursive: true });
  assert.match(appleSendNotice(open), /WARNING/);
  assert.ok(appleSendNotice(open).includes(b));
  mkdirSync(a, { recursive: true });
  const both = appleSendNotice(open);
  assert.ok(both.includes(`${a} and ${b}`), both);
  assert.match(both, /Back that folder up first\. A Mac or GitHub avoids this/);
  assert.doesNotMatch(appleSendNotice(o), /WARNING/, "a private home folder protects them");
  assert.match(
    appleSendNotice({ ...o, version: "2.238.0" }),
    /WARNING.*up to 2\.237\.0, not 2\.238/,
  );

  const linux = { ...open, platform: "linux" };
  assert.doesNotMatch(appleSendNotice(linux), /WARNING/, "fastlane uses a temp folder there");
  const shell = { ...o.env, FASTLANE_ITUNES_TRANSPORTER_USE_SHELL_SCRIPT: "1" };
  assert.match(appleSendNotice({ ...linux, env: shell }), /WARNING/);
});

test("a folder that Java can't read: its short name, or a warning before the approval", () => {
  const dir = "C:/Проект";
  const file = "C:\\Windows\\System32\\cmd.exe";
  const calls = [];
  const said = (text, same = true) => ({
    platform: "win32",
    tool: () => ({ options: { cwd: "C:\\Windows\\System32" } }),
    exec: (...call) => calls.push(call) && Buffer.from(`${text}\r\n`, "utf16le"),
    real: (p) => (same ? "the folder" : p),
  });
  assert.equal(plainPath("C:/my game", said("")), "C:/my game");
  assert.deepEqual(calls, []);
  assert.equal(plainPath(dir, said("C:\\98D4~1")), "C:\\98D4~1");
  assert.equal(calls[0][0], file, "Windows' own cmd.exe by its full path, never by name");
  assert.ok(
    !calls[0][1].join(" ").includes("Проект"),
    "the folder's name is no part of the command",
  );
  assert.equal(calls[0][2].cwd, dir);
  assert.equal(plainPath(dir, said("C:\\Проект")), null, "the drive keeps no short names");
  assert.equal(plainPath(dir, said("C:\\Windows", false)), null, "cmd.exe started somewhere else");
  assert.equal(plainPath(dir, { ...said(""), tool: () => assert.fail() }), null);
  assert.equal(plainPath(dir, { platform: "linux" }), dir);

  const o = { ...ready(), root: makeTempDir("Проект-") };
  assert.match(
    appleSendNotice({ ...o, plain: () => null }),
    /likely to fail: .*letters that Apple's tool can't read.*Move the project/,
  );
  assert.doesNotMatch(appleSendNotice({ ...o, plain: () => "C:/98D4~1" }), /likely to fail/);
  assert.doesNotMatch(appleSendNotice({ ...o, platform: "linux", plain: () => null }), /letters/);
});

test("a folder name with signs that mean something to cmd.exe is only a name", {
  skip: process.platform !== "win32" && "only Windows has cmd.exe",
}, () => {
  const base = makeTempDir("names-");
  for (const name of ["Про & echo x", "Про%PATH%", "Про^!a!", "Про' (x), y;z=1"]) {
    const dir = join(base, name);
    mkdirSync(dir);
    // A planted program in the folder is not started.
    writeFileSync(join(dir, "cmd.exe"), "not a program");
    const short = plainPath(dir);
    if (short !== null) assert.equal(realpathSync.native(short), realpathSync.native(dir), name);
  }
});

test("the fastlane that runs: Gemfile.lock's with a Gemfile, else the installed one", () => {
  const root = makeTempDir("lock-");
  assert.equal(fastlaneVersion(root, "fastlane 2.237.0"), "2.237.0");
  assert.equal(fastlaneVersion(root), null);
  put(join(root, "Gemfile"));
  assert.equal(fastlaneVersion(root, "fastlane 2.237.0"), null, "not the one that Bundler runs");
  put(
    join(root, "Gemfile.lock"),
    "  specs:\r\n    fastlane (2.227.0)\r\n      fastlane-sirp (>= 1)\r\n",
  );
  assert.equal(fastlaneVersion(root), "2.227.0");
});

test("a private home folder replaces both names, and Ruby still finds its gems", () => {
  const env = { Home: "C:\\Users\\me", UserProfile: "C:\\Users\\me", PATH: "p" };
  const gems = process.platform === "win32" ? "C:/gems;C:/more" : "/gems:/more";
  const { BUNDLE_USER_HOME, ...own } = withPrivateHome(env, "C:\\my games\\home", gems);
  assert.deepEqual(own, {
    PATH: "p",
    HOME: "C:/my games/home",
    USERPROFILE: "C:/my games/home",
    JAVA_TOOL_OPTIONS: '"-Duser.home=C:/my games/home"',
    GEM_PATH: gems,
  });
  assert.equal(BUNDLE_USER_HOME, join("C:\\Users\\me", ".bundle"));
  const own_java = { ...env, java_tool_options: "-Dproxy=p -Duser.home=C:/other" };
  const both = withPrivateHome(own_java, "h").JAVA_TOOL_OPTIONS;
  assert.equal(both, '-Dproxy=p -Duser.home=C:/other "-Duser.home=h"', "the last one counts");
  assert.equal(withPrivateHome(env, "h", "an error message").GEM_PATH, undefined);
});
