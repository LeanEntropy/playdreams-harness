// The versions of the harness for Codex: 1.225.0-codex.1 is the first Codex build of harness 1.225.0.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isNewer } from "../update-check.mjs";
import { byVersion, partsOf, versionsIn, wrongEdition } from "./codex-release.mjs";
import { parseReleases } from "./release-notes.mjs";
import { compareVersions, inVersionRange } from "./row-stamp.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { compareVersion } from "./update-summary.mjs";

const IN_ORDER = [
  "1.224.0-codex.3",
  "1.225.0",
  "1.225.0-codex.1",
  "1.225.0-codex.2",
  "1.225.0-codex.9",
  "1.225.0-codex.10",
  "1.225.1-codex.1",
  "1.226.0-codex.1",
];

test("the harness version counts first, then the Codex number, in every comparison", () => {
  assert.deepEqual([...IN_ORDER].reverse().sort(byVersion), IN_ORDER);
  for (const [i, low] of IN_ORDER.slice(0, -1).entries()) {
    const high = IN_ORDER[i + 1];
    assert.equal(compareVersion(low, high), -1, `${low} < ${high}`);
    assert.equal(compareVersions(low, high), -1, `${low} < ${high}`);
    assert.ok(isNewer(high, low) && !isNewer(low, high) && !isNewer(low, low), `${low} < ${high}`);
  }
  for (const not of [
    "1.225",
    "1.225.0-codex",
    "1.225.0-codex.0",
    "1.225.0-beta.1",
    "1.225.0-codex.1-x",
    "",
  ])
    assert.equal(partsOf(not), null, not);
});

test("only codex-v tags are versions of this edition, newest last", () => {
  const listing = [...IN_ORDER.map((v) => `a\trefs/tags/codex-v${v}`), "a\trefs/tags/v9.0.0"];
  listing.push("a\trefs/tags/codex-v1.226.0-codex.1^{}", "a\trefs/tags/codex-v2.0.0-rc.1");
  assert.deepEqual(versionsIn(listing.join("\n")), IN_ORDER);
  const json = JSON.stringify([
    { ref: "refs/tags/codex-v1.225.0-codex.2" },
    { ref: "refs/tags/v9.0.0" },
  ]);
  assert.deepEqual(versionsIn(json), ["1.225.0-codex.2"]);
});

test("release notes and reports read the Codex number", () => {
  const changelog = ["## v1.225.0-codex.2\n- a", "## v1.225.0-codex.1\n- b"];
  assert.deepEqual(
    parseReleases(JSON.stringify({ changelog })).map((r) => r.version),
    ["1.225.0-codex.2", "1.225.0-codex.1"],
  );
  const row = { harnessVersion: "1.225.0-codex.1" };
  assert.ok(inVersionRange(row, { since: "1.225.0", until: "1.226.0" }));
  assert.ok(!inVersionRange(row, { since: "1.225.0-codex.2" }));
});

test("both editions for Codex fit together, the one for another program does not", () => {
  const tree = (distribution) => {
    const root = makeTempDir("codex-mark-");
    mkdirSync(join(root, ".playdreams"));
    writeFileSync(join(root, ".playdreams/update-source.json"), JSON.stringify({ distribution }));
    writeFileSync(join(root, ".playdreams/template-manifest.json"), "{}");
    return root;
  };
  const [dev, open, other] = ["codex-dev", "codex-public", "public"].map(tree);
  assert.equal(wrongEdition(open, dev), null);
  assert.equal(wrongEdition(dev, open), null);
  assert.match(wrongEdition(other, open), /is not the PlayDreams harness for Codex/);
  assert.match(wrongEdition(open, other), /another edition/);
});
