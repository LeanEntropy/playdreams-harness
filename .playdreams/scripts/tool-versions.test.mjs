// In-house version maths for tool currency: SemVer prerelease ordering, Godot and Unity labels and
// tracks, ranges, declared-range floors. No `semver` dependency (hook code stays zero-dep).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bumpKind,
  compareVersions,
  isPrerelease,
  parseVersion,
  rangeFloor,
  satisfies,
  trackKey,
} from "./tool-versions.mjs";

const sorted = (parser, list) => [...list].sort((a, b) => compareVersions(parser, a, b));

test("semver: prerelease ordering follows SemVer 2.0 §11", () => {
  const want = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.10.0",
    "2.0.0",
  ];
  assert.deepEqual(sorted("semver", [...want].reverse()), want);
  assert.equal(isPrerelease(parseVersion("semver", "4.5.0-beta.1")), true);
  assert.equal(isPrerelease(parseVersion("semver", "4.5.0")), false);
  assert.equal(parseVersion("semver", "latest"), null);
  assert.equal(compareVersions("semver", "v1.2.3", "1.2.3"), 0);
});

test("godot: stable, short and beta labels order and track by major.minor", () => {
  const want = [
    "4.6.stable",
    "4.6.2.stable",
    "4.7-dev2",
    "4.7-beta1",
    "4.7-rc1",
    "4.7.stable",
    "4.7.2-stable",
    "4.8-beta1",
  ];
  assert.deepEqual(sorted("godot", [...want].reverse()), want);
  assert.equal(compareVersions("godot", "4.6.2.stable", "4.6.2-stable"), 0);
  assert.equal(compareVersions("godot", "4.6", "4.6.0.stable"), 0);
  assert.equal(trackKey("major-minor", parseVersion("godot", "4.6.2.stable")), "4.6");
  assert.equal(isPrerelease(parseVersion("godot", "4.8-beta1")), true);
  assert.equal(parseVersion("godot", "4.6.2.stable.official.71f334935")?.nums.join("."), "4.6.2");
});

test("unity: a < b < f channels within a stream; track is the stream", () => {
  const want = [
    "6000.0.41a1",
    "6000.0.41b3",
    "6000.0.41f1",
    "6000.0.41f2",
    "6000.0.42f1",
    "6000.1.1f1",
  ];
  assert.deepEqual(sorted("unity", [...want].reverse()), want);
  assert.equal(trackKey("stream", parseVersion("unity", "6000.0.41f1")), "6000.0");
  assert.equal(isPrerelease(parseVersion("unity", "6000.1.0b2")), true);
  assert.equal(parseVersion("unity", "6000.0"), null);
});

test("dotted: Android revisions, JDK, rc suffix", () => {
  assert.equal(compareVersions("dotted", "34.0.0", "35.0.2"), -1);
  assert.equal(compareVersions("dotted", "17", "17.0.11"), -1);
  assert.equal(compareVersions("dotted", "35.0.0-rc1", "35.0.0"), -1);
});

test("satisfies: comparator sets, unions and *", () => {
  assert.equal(satisfies("semver", "4.1.1", ">=4.1.0 <4.1.2"), true);
  assert.equal(satisfies("semver", "4.1.2", ">=4.1.0 <4.1.2"), false);
  assert.equal(satisfies("semver", "7.0.2", ">=7.0.0-0"), true);
  assert.equal(satisfies("semver", "6.9.9", ">=7.0.0-0"), false);
  assert.equal(satisfies("semver", "1.0.0", "<1.0.0 || =1.0.0"), true);
  assert.equal(satisfies("semver", "1.0.0", "*"), true);
  assert.equal(satisfies("semver", "junk", "*"), false);
  assert.equal(satisfies("semver", "1.0.0", ">=nope"), false);
});

test("trackKey, bumpKind and rangeFloor", () => {
  assert.equal(trackKey("stable", parseVersion("semver", "3.2.3")), "*");
  assert.equal(trackKey("major", parseVersion("semver", "3.2.3")), "3");
  const p = (v) => parseVersion("semver", v);
  assert.equal(bumpKind(p("3.2.3"), p("4.5.0")), "major");
  assert.equal(bumpKind(p("8.1.3"), p("8.3.6")), "minor");
  assert.equal(bumpKind(p("8.1.3"), p("8.1.4")), "patch");
  assert.equal(rangeFloor("^4.2.0"), "4.2.0");
  assert.equal(rangeFloor("~0.185.1"), "0.185.1");
  assert.equal(rangeFloor("latest"), null);
  assert.equal(rangeFloor("github:user/repo"), null);
});
