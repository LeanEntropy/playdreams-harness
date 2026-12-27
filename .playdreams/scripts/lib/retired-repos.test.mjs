// The retired dev-repo URL: for a DEV install a stamped or recorded old URL reads as "not set", falls
// back to the current default, is rewritten on the next update, and never gets a token. A PUBLIC
// install owns that URL now: it keeps it, gets the token, and never resolves to the dev default.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hashContent, SEED_HASHES_PATH } from "../install-into.mjs";
import { refresh } from "../update-check.mjs";
import {
  DEFAULT_HARNESS_REPO,
  readUpdateSource,
  resolveSource,
  runUpdate,
} from "../update-harness.mjs";
import { isRetiredRepo, RETIRED_HARNESS_REPOS } from "./retired-repos.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { signFakeSource } from "./update-release-testkit.mjs";

const OLD = RETIRED_HARNESS_REPOS[0];
const PUBLIC = "https://github.com/o/other-harness.git";
const PD = ".playdreams";

test("isRetiredRepo: the old URL in any form; never the current default or the public repo", () => {
  const bare = OLD.replace(/\.git$/, "");
  for (const u of [OLD, bare, `${bare}/`, bare.replace("https://github.com/", "git@github.com:")])
    assert.equal(isRetiredRepo(u), true, u);
  for (const u of [DEFAULT_HARNESS_REPO, PUBLIC, `${bare}-public.git`, "/clone", null, ""])
    assert.equal(isRetiredRepo(u), false, String(u));
});

test("isRetiredRepo: a public install owns the old URL", () => {
  assert.equal(isRetiredRepo(OLD, { distribution: "public" }), false);
  for (const d of [undefined, "dev", "legacy", "unknown"])
    assert.equal(isRetiredRepo(OLD, { distribution: d }), true, String(d));
});

test("public install: its org-URL stamp is kept; never the dev default", () => {
  const stamp = { distribution: "public", repo: OLD, private: true };
  const s = readUpdateSource("/p", { fsLike: { readFileSync: () => JSON.stringify(stamp) } });
  assert.deepEqual(s, { repo: OLD, distribution: "public", private: true });
  const pub = { distribution: "public" };
  for (const rec of [null, { source: OLD }, { source: DEFAULT_HARNESS_REPO }])
    assert.deepEqual(
      resolveSource(pub, rec, OLD),
      { kind: "git", value: OLD },
      String(rec?.source),
    );
});

test("a stamped retired repo falls back to the current default", () => {
  const fsLike = { readFileSync: () => JSON.stringify({ repo: OLD, distribution: "dev" }) };
  const s = readUpdateSource("/p", { fsLike });
  assert.equal(s.repo, DEFAULT_HARNESS_REPO);
  assert.deepEqual(resolveSource({}, null, OLD), { kind: "git", value: DEFAULT_HARNESS_REPO });
  const pub = { readFileSync: () => JSON.stringify({ repo: PUBLIC, private: false }) };
  assert.equal(readUpdateSource("/p", { fsLike: pub }).repo, PUBLIC, "public stamp kept");
});

test("a recorded retired source falls back to the stamp; other recorded sources are kept", () => {
  assert.deepEqual(resolveSource({}, { source: OLD }, PUBLIC), { kind: "git", value: PUBLIC });
  assert.deepEqual(resolveSource({}, { source: OLD }), {
    kind: "git",
    value: DEFAULT_HARNESS_REPO,
  });
  assert.deepEqual(resolveSource({}, { source: "/clone" }, PUBLIC), {
    kind: "local",
    value: "/clone",
  });
});

test("update check: no token goes to the retired URL; a retired stamp checks the default", async () => {
  const seen = [];
  const fetchFn = async (url, { headers }) => {
    seen.push({ url, auth: headers.Authorization ?? null });
    return { ok: true, text: async () => JSON.stringify({ templateVersion: "9.9.9" }) };
  };
  const deps = { fetchFn, env: { GH_TOKEN: "t" }, gitRunner: () => "" };
  const root = makeTempDir("pd-retired-");
  await refresh(root, { ...deps, source: { kind: "git", value: OLD } });
  assert.equal(seen[0].auth, null, "token withheld from the retired URL");
  mkdirSync(join(root, PD), { recursive: true });
  writeFileSync(join(root, PD, "harness-version.json"), JSON.stringify({ source: OLD }));
  const def = DEFAULT_HARNESS_REPO.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  // An unmarked stamp never resolves GitHub credentials (only `"private": true` does, fe1940ce).
  writeFileSync(join(root, PD, "update-source.json"), JSON.stringify({ repo: OLD }));
  await refresh(root, deps);
  assert.ok(seen[1].url.includes(`/repos/${def}/contents`), seen[1].url);
  assert.equal(seen[1].auth, null, "unmarked stamp: no token");
  // Even a stamp marked private names the RETIRED repo, not the default it falls back to, so the
  // default gets no token either: credentials go only to the exact repo the stamp marks private.
  writeFileSync(join(root, PD, "update-source.json"), JSON.stringify({ repo: OLD, private: true }));
  await refresh(root, deps);
  assert.ok(seen[2].url.includes(`/repos/${def}/contents`), seen[2].url);
  assert.equal(
    seen[2].auth,
    null,
    "private stamp of a retired repo: still no token for the default",
  );
});

test("update check: a public install with the org-URL stamp checks it WITH the token", async () => {
  const seen = [];
  const fetchFn = async (url, { headers }) => {
    seen.push({ url, auth: headers.Authorization ?? null });
    return { ok: true, text: async () => JSON.stringify({ templateVersion: "9.9.9" }) };
  };
  const root = makeTempDir("pd-retired-pub-");
  mkdirSync(join(root, PD), { recursive: true });
  const stamp = { distribution: "public", repo: OLD, private: true };
  writeFileSync(join(root, PD, "update-source.json"), JSON.stringify(stamp));
  writeFileSync(join(root, PD, "harness-version.json"), JSON.stringify({ source: OLD }));
  await refresh(root, { fetchFn, env: { GH_TOKEN: "t" }, gitRunner: () => "" });
  const old = OLD.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  assert.ok(seen[0].url.includes(`/repos/${old}/contents`), seen[0].url);
  assert.equal(seen[0].auth, "Bearer t", "a private public-repo gets the token");
});

test("runUpdate: a recorded retired source updates from the default and is rewritten", async () => {
  const manifest = (v) =>
    JSON.stringify({ templateVersion: v, managed: { files: ["CLAUDE.md"], directories: [] } });
  const files = {
    [`proj/${PD}/template-manifest.json`]: manifest("1.40"),
    [`proj/${PD}/config.json`]: JSON.stringify({ engine: "godot" }),
    [`proj/${PD}/harness-version.json`]: JSON.stringify({ version: "1.40", source: OLD }),
    [`proj/${PD}/update-source.json`]: JSON.stringify({ repo: OLD, distribution: "dev" }),
    "proj/CLAUDE.md": "v1",
    [`cache/${PD}/template-manifest.json`]: manifest("1.49"),
    [SEED_HASHES_PATH.replace(PD, `cache/${PD}`)]: JSON.stringify({
      "CLAUDE.md": [hashContent("v1")],
    }),
    "cache/CLAUDE.md": "v2",
  };
  signFakeSource(files, "cache");
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    readFileSync: (p) => {
      if (norm(p) in files) return files[norm(p)];
      throw new Error(`ENOENT ${norm(p)}`);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
  const git = [];
  const gitRunner = (args) => {
    git.push(args.join(" "));
    return args[0] === "rev-parse" ? "newcommit" : "";
  };
  const res = await runUpdate({ cwd: "proj", fsLike, gitRunner, cacheDir: "cache", log: () => {} });
  assert.equal(res.ok, true);
  assert.ok(
    git.some((g) => g.startsWith("remote add origin") && g.includes(DEFAULT_HARNESS_REPO)),
    git.join(),
  );
  assert.ok(!git.some((g) => g.includes(OLD)), "the retired URL is never fetched");
  const state = JSON.parse(files[`proj/${PD}/harness-version.json`]);
  assert.equal(state.source, DEFAULT_HARNESS_REPO, "recorded source rewritten");
});
