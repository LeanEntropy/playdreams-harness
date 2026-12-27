import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findPhone, installApk } from "./phone.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const sdk = makeTempDir("phone-");
mkdirSync(join(sdk, "platform-tools"));
for (const n of ["adb", "adb.exe"]) writeFileSync(join(sdk, "platform-tools", n), "x");
const env = { ANDROID_SDK_ROOT: sdk };
const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
const PIXEL = "9A1B  device product:oriole model:Pixel_6 device:oriole transport_id:1";
const find = (lines, opts = {}) =>
  findPhone({
    env,
    run: () => ok(`List of devices attached\r\n${lines.join("\r\n")}\r\n\r\n`),
    ...opts,
  });

test("the one connected phone is used, by its name", () => {
  const p = find([PIXEL]);
  assert.deepEqual([p.serial, p.name, p.emulator], ["9A1B", "Pixel 6 (9A1B)", false]);
  assert.equal(find(["emulator-5554 device model:sdk_gphone64"]).emulator, true);
});

test("every other case says what to do", () => {
  assert.throws(() => find([]), /no phone is connected.*Build number.*USB debugging/s);
  assert.throws(() => find(["9A1B  unauthorized transport_id:1"]), /unlock it and accept/);
  assert.throws(() => find(["9A1B  offline"]), /unplug/);
  assert.throws(
    () => find([PIXEL, "7C  device model:Tab"]),
    /--serial: Pixel 6 \(9A1B\), Tab \(7C\)/,
  );
  assert.equal(find([PIXEL, "7C  device model:Tab"], { serial: "7C" }).serial, "7C");
  assert.throws(() => find([PIXEL], { serial: "7C" }), /no device 7C/);
  const dead = () => ({ status: 1, stdout: "", stderr: "cannot bind" });
  assert.throws(() => findPhone({ env, run: dead }), /adb does not answer: cannot bind/);
  assert.throws(
    () => findPhone({ env: { ANDROID_SDK_ROOT: makeTempDir("nosdk-") } }),
    /platform-tools/,
  );
});

const phone = { adb: "adb", serial: "9A1B" };
const install = (answer) => {
  const calls = [];
  const run = (_, args) => {
    calls.push(args.slice(2).join(" "));
    return args[2] === "install" ? answer : ok("");
  };
  return { calls, go: () => installApk({ phone, file: "C:/a b/x.apk", appId: "com.a.b", run }) };
};

test("installing keeps the saves and starts the app", () => {
  const i = install(ok("Performing Streamed Install\r\nSuccess\r\n"));
  assert.equal(i.go().started, true);
  assert.equal(i.calls[0], "install -r C:/a b/x.apk");
  assert.match(i.calls[1], /monkey -p com\.a\.b/);
});

test("a refused install explains itself, keeps the APK and never uninstalls", () => {
  const cases = [
    [
      "INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match",
      /another key.*deletes its saved/,
    ],
    ["INSTALL_FAILED_VERSION_DOWNGRADE", /newer com\.a\.b/],
    ["INSTALL_FAILED_USER_RESTRICTED: Install canceled by user", /Install via USB/],
    ["INSTALL_FAILED_SOMETHING_NEW", /SOMETHING_NEW/],
  ];
  for (const [said, want] of cases) {
    const i = install({
      status: 1,
      stdout: "",
      stderr: `adb: failed to install x.apk: Failure [${said}]`,
    });
    assert.throws(i.go, want);
    assert.throws(i.go, /It is at C:\/a b\/x\.apk/);
    assert.ok(!i.calls.some((c) => /uninstall/.test(c)));
  }
  assert.throws(install(ok("nothing useful")).go, /not installed/, "exit 0 alone is not success");
});
