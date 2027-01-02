// update-source-freshness: a RECORDED local-clone source behind the org repo is not used silently
// (I232: a project pinned to a v1.114 clone stayed 63 releases behind with no warning).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkSourceFreshness,
  latestRelease,
  orgReleases,
  releasesBetween,
  semverCmp,
} from "./update-source-freshness.mjs";

const ORG = "https://github.com/org/harness.git";
const LS = [
  "aaa\trefs/tags/codex-v1.114.0",
  "bbb\trefs/tags/codex-v1.115.0",
  "ccc\trefs/tags/codex-v1.190.3",
  "ddd\trefs/tags/codex-v1.2.0",
  "eee\trefs/tags/v9.0.0",
].join("\n");
const local = { kind: "local", value: "C:/old/harness" };
const releases = orgReleases(ORG, { lsRemote: () => LS });

test("semverCmp and the release list order numerically, not as text", () => {
  assert.equal(semverCmp("1.190.3", "1.114.0") > 0, true);
  assert.equal(semverCmp("1.2.0", "1.10.0") < 0, true);
  assert.equal(semverCmp("1.2.0", "1.2.0"), 0);
  assert.equal(latestRelease(releases), "1.190.3");
  assert.equal(releasesBetween(releases, "1.114.0", "1.190.3"), 2);
});

test("a recorded local clone behind the org repo is replaced by the org repo, loudly", () => {
  const r = checkSourceFreshness({
    source: local,
    sourceFlag: null,
    localVersion: "1.114.0",
    releases,
    orgRepo: ORG,
  });
  assert.deepEqual(r.source, { kind: "git", value: ORG });
  const text = r.lines.join("\n");
  assert.match(text, /WARNING/);
  assert.match(text, /v1\.114\.0/);
  assert.match(text, /v1\.190\.3/);
  assert.match(text, /2 releases behind/);
  assert.match(text, /--source=C:\/old\/harness/);
});

test("a recorded local clone with no readable version counts as stale", () => {
  const r = checkSourceFreshness({ source: local, localVersion: null, releases, orgRepo: ORG });
  assert.equal(r.source.kind, "git");
});

test("an explicit --source is the user's choice: honoured, never second-guessed", () => {
  const r = checkSourceFreshness({
    source: local,
    sourceFlag: "C:/old/harness",
    localVersion: "1.114.0",
    releases,
    orgRepo: ORG,
  });
  assert.deepEqual(r, { source: local, lines: [] });
});

test("a current or newer local clone is used without a word", () => {
  for (const v of ["1.190.3", "1.191.0"]) {
    const r = checkSourceFreshness({ source: local, localVersion: v, releases, orgRepo: ORG });
    assert.deepEqual(r, { source: local, lines: [] });
  }
});

test("offline (the org repo unreachable) keeps the local source and says it was not checked", () => {
  const none = orgReleases(ORG, {
    lsRemote: () => {
      throw new Error("Could not resolve host");
    },
  });
  assert.equal(none, null);
  const r = checkSourceFreshness({
    source: local,
    localVersion: "1.114.0",
    releases: none,
    orgRepo: ORG,
  });
  assert.deepEqual(r.source, local);
  assert.match(r.lines.join("\n"), /could not reach/i);
});

// runUpdate wiring: a fake project whose harness-version.json records the local clone "SRC".
function fakeRun(srcVersion) {
  const files = {
    "proj/.playdreams/template-manifest.json": '{"templateVersion":"1.114.0"}',
    "proj/.playdreams/harness-version.json": '{"version":"1.114.0","commit":"c1","source":"SRC"}',
    "SRC/.playdreams/template-manifest.json": `{"templateVersion":"${srcVersion}"}`,
  };
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    readFileSync: (p) => {
      if (norm(p) in files) return files[norm(p)];
      throw new Error("ENOENT");
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: () => {},
    readdirSync: () => [],
  };
  const git = [];
  const gitRunner = (args) => {
    git.push(args.join(" "));
    return args[0] === "rev-parse" ? "c1" : "";
  };
  return { fsLike, gitRunner, git };
}

test("runUpdate: a stale recorded clone is swapped for the org repo; offline keeps it", async () => {
  const { runUpdate, DEFAULT_HARNESS_REPO } = await import("../update-harness.mjs");
  const run = async (srcVersion, orgReleasesFn, extra = {}) => {
    const f = fakeRun(srcVersion);
    const logs = [];
    await runUpdate({
      cwd: "proj",
      ...f,
      cacheDir: "cache",
      orgReleasesFn,
      log: (m) => logs.push(m),
      ...extra,
    });
    return { logs: logs.join("\n"), git: f.git };
  };
  const stale = await run("1.114.0", () => ["1.114.0", "1.190.3"]);
  assert.match(stale.logs, /WARNING: the recorded source SRC/);
  assert.ok(
    stale.git.some((g) => g.startsWith("remote add origin") && g.includes(DEFAULT_HARNESS_REPO)),
  );
  const offline = await run("1.114.0", () => null);
  assert.match(offline.logs, /could not reach/);
  assert.ok(!offline.git.some((g) => g.startsWith("remote add origin")), "the local clone is used");
  const current = await run("1.190.3", () => ["1.190.3"]);
  assert.doesNotMatch(current.logs, /WARNING|could not reach/);
  const explicit = await run("1.114.0", () => ["1.190.3"], { sourceFlag: "SRC" });
  assert.doesNotMatch(explicit.logs, /WARNING/);
  assert.ok(!explicit.git.some((g) => g.startsWith("remote add origin")));
});

test("a git source is never checked", () => {
  const src = { kind: "git", value: ORG };
  assert.deepEqual(checkSourceFreshness({ source: src, releases, orgRepo: ORG }), {
    source: src,
    lines: [],
  });
});
