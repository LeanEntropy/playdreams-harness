// The SessionStart "newer harness available" line: semver compare, a cached latest version with a
// TTL, a detached refresh that never adds wall time, once per session, silent on every failure.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import {
  FETCH_TIMEOUT_MS,
  fetchLatestVersion,
  githubRepo,
  isNewer,
  maybeRefresh,
  parseVersion,
  RETRY_MS,
  readCache,
  refresh,
  resolveToken,
  TTL_MS,
  UPDATE_CHECK_CACHE,
  updateBanner,
  updateCheckEnabled,
  updateLine,
} from "./update-check.mjs";
import { DEFAULT_HARNESS_REPO } from "./update-harness.mjs";

const NOW = Date.parse("2026-10-13T12:00:00Z");
// The legacy default repo, whichever distribution this tree is (the public export relinks it).
const GH = { kind: "git", value: DEFAULT_HARNESS_REPO };
const { owner: GH_OWNER, repo: GH_REPO } = githubRepo(DEFAULT_HARNESS_REPO);
const GH_API = `repos/${GH_OWNER}/${GH_REPO}/contents`;

function withRoot(fn) {
  const root = makeTempDir("update-check-");
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
async function withRootAsync(fn) {
  const root = makeTempDir("update-check-");
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
function seedCache(root, data) {
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, UPDATE_CHECK_CACHE), JSON.stringify(data));
}
function spy() {
  const calls = [];
  const fn = (root) => calls.push(root);
  fn.calls = calls;
  return fn;
}
const fresh = (latest) => ({ latest, checkedAt: new Date(NOW - 60_000).toISOString() });
const banner = (root, o = {}) =>
  updateBanner(root, {
    installed: "1.153.0",
    sessionId: "s1",
    source: "startup",
    now: NOW,
    spawnRefresh: spy(),
    ...o,
  });

test("parseVersion: X.Y.Z and vX.Y.Z parse; pre-releases and junk do not", () => {
  assert.deepEqual(parseVersion("1.153.0"), [1, 153, 0, 0]);
  assert.deepEqual(parseVersion("v2.0.10"), [2, 0, 10, 0]);
  assert.deepEqual(parseVersion("1.154.0-codex.2"), [1, 154, 0, 2]);
  assert.equal(parseVersion("1.154.0-beta.1"), null);
  assert.equal(parseVersion("latest"), null);
  assert.equal(parseVersion(undefined), null);
});

test("isNewer: only a strictly greater release counts", () => {
  assert.equal(isNewer("1.154.0", "1.153.0"), true);
  assert.equal(isNewer("1.153.10", "1.153.9"), true);
  assert.equal(isNewer("2.0.0", "1.999.999"), true);
  assert.equal(isNewer("1.153.0", "1.153.0"), false);
  assert.equal(isNewer("1.152.9", "1.153.0"), false);
  assert.equal(isNewer("1.154.0-rc.1", "1.153.0"), false);
  assert.equal(isNewer("garbage", "1.153.0"), false);
  assert.equal(isNewer("1.154.0", null), false);
});

test("updateLine: the exact banner text", () => {
  assert.equal(
    updateLine("1.154.0", "1.153.0"),
    "[update] New PlayDreams Harness version available: v1.154.0 (you have v1.153.0). To update, run /update-playdreams-harness",
  );
});

test("banner: fresh cache with a newer version announces, without a refresh", () =>
  withRoot((root) => {
    seedCache(root, fresh("1.154.0"));
    const spawnRefresh = spy();
    assert.match(banner(root, { spawnRefresh }), /v1\.154\.0 \(you have v1\.153\.0\)/);
    assert.equal(spawnRefresh.calls.length, 0);
  }));

test("banner: same or older cached version is silent", () =>
  withRoot((root) => {
    seedCache(root, fresh("1.153.0"));
    assert.equal(banner(root), null);
    seedCache(root, fresh("1.150.0"));
    assert.equal(banner(root), null);
  }));

test("banner: missing cache fires a detached refresh and prints nothing", () =>
  withRoot((root) => {
    const spawnRefresh = spy();
    assert.equal(banner(root, { spawnRefresh }), null);
    assert.deepEqual(spawnRefresh.calls, [root]);
    assert.ok(readCache(root).attemptedAt, "the attempt is stamped so the next session waits");
  }));

test("banner: stale cache still announces from the cache AND fires a refresh", () =>
  withRoot((root) => {
    seedCache(root, { latest: "1.154.0", checkedAt: new Date(NOW - TTL_MS - 1).toISOString() });
    const spawnRefresh = spy();
    assert.match(banner(root, { spawnRefresh }), /v1\.154\.0/);
    assert.equal(spawnRefresh.calls.length, 1);
  }));

test("banner: a recent failed attempt is not retried before RETRY_MS", () =>
  withRoot((root) => {
    seedCache(root, { attemptedAt: new Date(NOW - RETRY_MS + 60_000).toISOString() });
    const spawnRefresh = spy();
    banner(root, { spawnRefresh });
    assert.equal(spawnRefresh.calls.length, 0);
    seedCache(root, { attemptedAt: new Date(NOW - RETRY_MS - 1).toISOString() });
    banner(root, { spawnRefresh });
    assert.equal(spawnRefresh.calls.length, 1);
  }));

test("banner: once per session — not again for the same id, nor on resume/clear/compact", () =>
  withRoot((root) => {
    seedCache(root, fresh("1.154.0"));
    assert.ok(banner(root));
    assert.equal(banner(root), null, "same session id never repeats");
    for (const source of ["resume", "clear", "compact"])
      assert.equal(banner(root, { sessionId: `s-${source}`, source }), null, source);
    assert.ok(banner(root, { sessionId: "s2" }), "a NEW session announces again");
  }));

test("banner: disabled flag prints nothing and never refreshes", () =>
  withRoot((root) => {
    seedCache(root, { latest: "1.154.0" }); // stale: would otherwise refresh
    writeFileSync(
      join(root, ".playdreams/config.json"),
      JSON.stringify({ updateCheck: { enabled: false } }),
    );
    assert.equal(updateCheckEnabled(root), false);
    const spawnRefresh = spy();
    assert.equal(banner(root, { spawnRefresh }), null);
    assert.equal(spawnRefresh.calls.length, 0);
  }));

test("updateCheckEnabled: default true; malformed config stays enabled", () =>
  withRoot((root) => {
    assert.equal(updateCheckEnabled(root), true);
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(join(root, ".playdreams/config.json"), "{not json");
    assert.equal(updateCheckEnabled(root), true);
  }));

test("banner: a BOM-prefixed cache (Windows PowerShell's utf8) still reads", () =>
  withRoot((root) => {
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    writeFileSync(join(root, UPDATE_CHECK_CACHE), `﻿${JSON.stringify(fresh("1.154.0"))}`);
    assert.match(banner(root), /v1\.154\.0/);
  }));

test("banner: malformed cache and a throwing spawn never throw", () =>
  withRoot((root) => {
    mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
    writeFileSync(join(root, UPDATE_CHECK_CACHE), "{oops");
    const boom = () => {
      throw new Error("spawn failed");
    };
    assert.equal(banner(root, { spawnRefresh: boom }), null);
    assert.equal(banner(root, { installed: "not-a-version" }), null);
  }));

test("githubRepo: https and ssh GitHub URLs; anything else is null", () => {
  assert.deepEqual(githubRepo("https://github.com/a/b.git"), { owner: "a", repo: "b" });
  assert.deepEqual(githubRepo("git@github.com:a/b.git"), { owner: "a", repo: "b" });
  assert.equal(githubRepo("https://gitlab.com/a/b.git"), null);
});

const manifestResponse =
  (body, status = 200) =>
  async () => ({
    ok: status === 200,
    status,
    text: async () => body,
  });

// The fake GitHub answers both requests with one text: the list of tags and the manifest.
const TAG = "refs/tags/codex-v1.2.0";

test("fetchLatestVersion: reads templateVersion from the newest codex-v release's manifest, with the token", async () => {
  let seen;
  const fetchFn = async (url, init) => {
    seen = { url, init };
    return manifestResponse(JSON.stringify({ templateVersion: "1.154.0", ref: TAG }))();
  };
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn, token: "t0k" }), "1.154.0");
  assert.equal(
    seen.url,
    `https://api.github.com/${GH_API}/.playdreams/template-manifest.json?ref=codex-v1.2.0`,
  );
  assert.equal(seen.init.headers.Authorization, "Bearer t0k");
});

test("fetchLatestVersion: timeout, HTTP error, malformed body and pre-release all yield null", async () => {
  const hang = () => new Promise(() => {});
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn: hang, timeoutMs: 30 }), null);
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn: manifestResponse("", 404) }), null);
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn: manifestResponse("<html>") }), null);
  const pre = manifestResponse(JSON.stringify({ templateVersion: "1.154.0-rc.1" }));
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn: pre }), null);
  const rejects = async () => {
    throw new Error("ENOTFOUND");
  };
  assert.equal(await fetchLatestVersion({ source: GH, fetchFn: rejects }), null);
  assert.ok(FETCH_TIMEOUT_MS <= 2000, "the hard timeout stays short");
});

test("fetchLatestVersion: a local source reads its manifest from disk, no network", async () =>
  withRootAsync(async (root) => {
    mkdirSync(join(root, ".playdreams"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams/template-manifest.json"),
      JSON.stringify({ templateVersion: "1.160.0" }),
    );
    writeFileSync(
      join(root, ".playdreams/update-source.json"),
      JSON.stringify({ distribution: "codex-dev" }),
    );
    const fetchFn = () => assert.fail("must not hit the network");
    const v = await fetchLatestVersion({ source: { kind: "local", value: root }, fetchFn });
    assert.equal(v, "1.160.0");
  }));

test("resolveToken: env first, then the git credential helper, never throws", () => {
  assert.equal(resolveToken({ env: { GITHUB_TOKEN: "a" }, gitRunner: () => "" }), "a");
  assert.equal(resolveToken({ env: { GH_TOKEN: "b" }, gitRunner: () => "" }), "b");
  const helper = () => "protocol=https\nhost=github.com\nusername=x\npassword=c\n";
  assert.equal(resolveToken({ env: {}, gitRunner: helper }), "c");
  const fails = () => {
    throw new Error("terminal prompts disabled");
  };
  assert.equal(resolveToken({ env: {}, gitRunner: fails }), null);
});

test("refresh: success writes latest + checkedAt and keeps the announced sessions", async () =>
  withRootAsync(async (root) => {
    seedCache(root, { latest: "1.150.0", announced: ["s1"] });
    const fetchFn = manifestResponse(JSON.stringify({ templateVersion: "1.154.0", ref: TAG }));
    await refresh(root, { now: NOW, fetchFn, source: GH, env: {}, gitRunner: () => "" });
    const c = JSON.parse(readFileSync(join(root, UPDATE_CHECK_CACHE), "utf8"));
    assert.equal(c.latest, "1.154.0");
    assert.equal(c.checkedAt, new Date(NOW).toISOString());
    assert.deepEqual(c.announced, ["s1"]);
  }));

// GitHub credentials (env token or the git credential helper) are read ONLY for a source the stamp
// marks `"private": true` (sol S5). A public, unmarked or unstamped source never reads them.
test("refresh: credentials only for a stamp marked private; any other source reads none", async () => {
  const run = (stamp, source) =>
    withRootAsync(async (root) => {
      if (stamp) {
        mkdirSync(join(root, ".playdreams"), { recursive: true });
        writeFileSync(join(root, ".playdreams/update-source.json"), JSON.stringify(stamp));
      }
      const seen = [];
      const fetchFn = async (url, { headers }) => {
        seen.push({ url, auth: headers.Authorization ?? null });
        return {
          ok: true,
          text: async () => JSON.stringify({ templateVersion: "1.200.0", ref: TAG }),
        };
      };
      let helper = 0;
      const gitRunner = () => {
        helper++;
        return "password=h\n";
      };
      let envReads = 0;
      const env = new Proxy(
        { GH_TOKEN: "t" },
        {
          get(o, k) {
            if (k === "GH_TOKEN" || k === "GITHUB_TOKEN") envReads++;
            return o[k];
          },
        },
      );
      await refresh(root, { now: NOW, fetchFn, env, gitRunner, ...(source ? { source } : {}) });
      return { ...seen.at(-1), credentialReads: helper + envReads };
    });
  const pub = await run({ repo: "https://github.com/o/pub.git", private: false });
  assert.match(pub.url, /repos\/o\/pub\/contents/);
  assert.deepEqual([pub.auth, pub.credentialReads], [null, 0], "public: no credentials read");
  const unmarked = await run({ repo: "https://github.com/o/pub.git" });
  assert.deepEqual([unmarked.auth, unmarked.credentialReads], [null, 0], "unmarked: none");
  const legacy = await run(null);
  assert.ok(legacy.url.includes(GH_API), legacy.url);
  assert.deepEqual([legacy.auth, legacy.credentialReads], [null, 0], "no stamp: none");
  const given = await run(null, GH);
  assert.deepEqual([given.auth, given.credentialReads], [null, 0], "an unmarked source: none");
  const priv = await run({ repo: "https://github.com/o/priv.git", private: true });
  assert.match(priv.url, /repos\/o\/priv\/contents/);
  assert.equal(priv.auth, "Bearer t", "an explicitly private stamp authenticates");
  const marked = await run(null, { ...GH, private: true });
  assert.equal(marked.auth, "Bearer t");
});

test("refresh: caches the release list (dates + security marks) beside latest", async () =>
  withRootAsync(async (root) => {
    const fetchFn = manifestResponse(
      JSON.stringify({
        templateVersion: "1.187.1",
        ref: TAG,
        changelog: [
          "## v1.187.1 (2026-11-14)\n### Fixes\n- fix(x): y",
          "## v1.187.0 (2026-11-14)\n### Fixes\n- fix(tool-currency): install gopeak past GHSA-v24g-v3px-jxv7",
        ],
      }),
    );
    await refresh(root, { now: NOW, fetchFn, source: GH, env: {}, gitRunner: () => "" });
    const c = readCache(root);
    assert.equal(c.latest, "1.187.1");
    assert.equal(c.releases.length, 2);
    assert.deepEqual(c.releases[1], { version: "1.187.0", date: "2026-11-14", security: true });
  }));

test("maybeRefresh: a stale cache fires the refresh once and stamps attemptedAt", () =>
  withRoot((root) => {
    seedCache(root, { latest: "1.150.0", checkedAt: new Date(NOW - TTL_MS - 1).toISOString() });
    const s = spy();
    assert.equal(maybeRefresh(root, { now: NOW, spawnRefresh: s }), true);
    assert.equal(s.calls.length, 1);
    assert.equal(readCache(root).attemptedAt, new Date(NOW).toISOString());
    assert.equal(maybeRefresh(root, { now: NOW + 1000, spawnRefresh: s }), false);
    assert.equal(s.calls.length, 1);
  }));

test("maybeRefresh: a fresh checkedAt does not fire; never throws", () =>
  withRoot((root) => {
    seedCache(root, fresh("1.150.0"));
    const s = spy();
    assert.equal(maybeRefresh(root, { now: NOW, spawnRefresh: s }), false);
    assert.equal(s.calls.length, 0);
    const boom = () => {
      throw new Error("spawn failed");
    };
    seedCache(root, {});
    assert.doesNotThrow(() => maybeRefresh(root, { now: NOW, spawnRefresh: boom }));
  }));

test("refresh: failure leaves the cached latest untouched and never throws", async () =>
  withRootAsync(async (root) => {
    seedCache(root, { latest: "1.150.0" });
    const fetchFn = async () => {
      throw new Error("offline");
    };
    await refresh(root, { now: NOW, fetchFn, source: GH, env: {}, gitRunner: () => "" });
    assert.equal(readCache(root).latest, "1.150.0");
    assert.equal(readCache(root).checkedAt, undefined);
  }));
