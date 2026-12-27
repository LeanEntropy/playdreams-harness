import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { atLeast, DEFAULT_MAJOR, MAJORS, packagesFor, resolveMajor } from "./capacitor-majors.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const NAMES = ["core", "cli", "android"];

/** A mobile/ folder whose lockfile and node_modules hold the given versions. */
function mobile({ locked, installed = locked, one = {} }) {
  const dir = makeTempDir("capmaj-");
  const packages = {};
  for (const n of NAMES) {
    if (locked) packages[`node_modules/@capacitor/${n}`] = { version: locked };
    const v = one[n] ?? installed;
    if (!v) continue;
    const at = join(dir, "node_modules/@capacitor", n);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "package.json"), JSON.stringify({ version: v }));
  }
  if (locked) writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ packages }));
  return dir;
}

test("8 and 9 are supported", () => {
  for (const [locked, major] of [
    ["8.7.1", 8],
    ["9.2.0", 9],
    ["9.9.9", 9],
  ]) {
    const r = resolveMajor(mobile({ locked }));
    assert.deepEqual([r.status, r.major, r.version], ["pass", major, locked]);
  }
});

test("7 and older are refused with the way forward", () => {
  for (const locked of ["7.4.3", "2.0.0"]) {
    const r = resolveMajor(mobile({ locked }));
    assert.equal(r.status, "fail");
    assert.match(r.reason, /npx cap migrate/);
  }
});

test("10 and newer are untested, which is never a pass", () => {
  const r = resolveMajor(mobile({ locked: "10.0.0" }));
  assert.deepEqual([r.status, r.major], ["unverifiable", 10]);
  assert.match(r.reason, /not been tested/);
});

test("not installed is absent, and still says which major the project uses", () => {
  const r = resolveMajor(mobile({ locked: "8.7.1", installed: null }));
  assert.deepEqual([r.status, r.major], ["absent", 8]);
  assert.match(r.reason, /npm ci/);
  assert.equal(resolveMajor(join(makeTempDir("capmaj-"), "none")).status, "absent");
});

test("a lockfile mismatch fails and names both versions", () => {
  for (const n of NAMES) {
    const r = resolveMajor(mobile({ locked: "9.2.0", one: { [n]: "9.1.0" } }));
    assert.equal(r.status, "fail");
    assert.match(r.reason, new RegExp(`@capacitor/${n}.*9\\.1\\.0.*9\\.2\\.0`));
  }
});

test("a missing or damaged lockfile, or packages of two majors, fails", () => {
  const dir = mobile({ locked: "9.2.0" });
  writeFileSync(join(dir, "package-lock.json"), "{ nope");
  assert.equal(resolveMajor(dir).status, "fail");
  rmSync(join(dir, "package-lock.json"));
  assert.match(resolveMajor(dir).reason, /package-lock\.json/);
  const mixed = mobile({ locked: "9.2.0", one: { cli: "8.7.1" } });
  writeFileSync(
    join(mixed, "package-lock.json"),
    JSON.stringify({
      packages: Object.fromEntries(
        NAMES.map((n) => [
          `node_modules/@capacitor/${n}`,
          { version: n === "cli" ? "8.7.1" : "9.2.0" },
        ]),
      ),
    }),
  );
  assert.match(resolveMajor(mixed).reason, /same version/);
});

test("the table: a supported default, exact versions, and the CLI kept out of the app", () => {
  assert.ok(MAJORS[DEFAULT_MAJOR]);
  for (const major of [8, 9]) {
    const { dependencies, devDependencies } = packagesFor(major);
    assert.deepEqual(Object.keys(devDependencies), ["@capacitor/cli"]);
    assert.deepEqual(Object.keys(dependencies).sort(), [
      "@capacitor/android",
      "@capacitor/app",
      "@capacitor/core",
    ]);
    for (const v of Object.values({ ...dependencies, ...devDependencies }))
      assert.match(v, new RegExp(`^${major}\\.\\d+\\.\\d+$`));
  }
});

test("versions compare by number, not by text", () => {
  assert.ok(
    atLeast("2026.1.10", "2026.1.4") && atLeast("9.2", "9.2.0") && !atLeast("2026.1.2", "2026.1.4"),
  );
});
