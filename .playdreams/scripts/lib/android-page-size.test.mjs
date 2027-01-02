// 16 KB memory pages, read from small stand-in apps. The builds that call this are tested in
// build-never-blocked, unity-build, mobile-build, mobile-release-build and capacitor-verify.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadAlignment, pageSizeReport, readPageSizes } from "./android-page-size.mjs";
import { elf64, KB4, KB16 } from "./elf-testkit.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { zip } from "./zip-testkit.mjs";

const app = (libs, name) =>
  zip(
    Object.entries(libs).map(([n, body]) => ({ name: n, body })),
    name,
  );

test("loadAlignment: the smallest loaded part decides; what is no 64-bit library is null", () => {
  assert.equal(loadAlignment(elf64(KB16, 0x10000)), KB16);
  assert.equal(loadAlignment(elf64(KB16, KB4)), KB4);
  const bit32 = elf64(KB16);
  bit32[4] = 1;
  const wild = elf64(KB16);
  wild.writeBigUInt64LE(0xffffffffffffn, 0x20);
  const cut = elf64(KB16).subarray(0, 100);
  for (const bad of [Buffer.from("x"), Buffer.alloc(200), bit32, wild, cut, elf64()])
    assert.equal(loadAlignment(bad), null);
});

test("an AAB and an APK: every 64-bit library of every module, and no 32-bit one", () => {
  const aab = app({
    "base/lib/arm64-v8a/libgood.so": elf64(KB16),
    "base/lib/arm64-v8a/libold.so": elf64(KB16, KB4),
    "base/lib/x86_64/libold.so": elf64(KB4),
    "base/lib/armeabi-v7a/libold.so": elf64(KB4),
    "extra/lib/arm64-v8a/libpack.so": elf64(KB4),
    "base/assets/lib.so": "x",
  });
  const small = ["base/lib/arm64-v8a/libold.so", "base/lib/x86_64/libold.so"];
  assert.deepEqual(readPageSizes(aab), {
    small: [...small, "extra/lib/arm64-v8a/libpack.so"],
    unread: [],
  });
  const apk = app({ "lib/arm64-v8a/libold.so": elf64(KB4) }, "app.apk");
  assert.deepEqual(readPageSizes(apk).small, ["lib/arm64-v8a/libold.so"]);
});

test("the warning names the files, the date and the fix for each engine", () => {
  const old = app({ "base/lib/arm64-v8a/libold.so": elf64(KB4) });
  for (const [engine, fix] of [
    ["godot", /\.NET 9/],
    ["unity", /6000\.0\.38f1/],
    ["capacitor", /update the plugin/],
  ]) {
    const { warning, note } = pageSizeReport(old, engine);
    assert.equal(note, undefined);
    assert.match(warning, /^1 native .*: base\/lib\/arm64-v8a\/libold\.so\. .*1 February 2027/);
    assert.match(warning, fix);
  }
});

test("nothing is said about a good app, or one without native code", () => {
  assert.deepEqual(pageSizeReport(app({ "lib/arm64-v8a/a.so": elf64(KB16) }), "godot"), {});
  assert.deepEqual(pageSizeReport(app({ "classes.dex": "x" }), "capacitor"), {});
});

test("what cannot be read is a note, and the other libraries are still checked", () => {
  const mixed = app({ "lib/arm64-v8a/data.so": "no elf", "lib/arm64-v8a/libold.so": elf64(KB4) });
  const r = pageSizeReport(mixed, "unity");
  assert.match(r.warning, /^1 native .*libold\.so/);
  assert.match(r.note, /not checked for lib\/arm64-v8a\/data\.so/);
  const broken = join(makeTempDir("pages-"), "broken.aab");
  writeFileSync(broken, "not a zip");
  for (const file of [broken, `${broken}.missing`]) {
    const { warning, note } = pageSizeReport(file, "godot");
    assert.equal(warning, undefined);
    assert.match(note, /^16 KB memory pages were not checked: /);
  }
});
