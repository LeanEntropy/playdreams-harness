// The refresh child's work: upstream versions with publish dates (npm `time`, OpenUPM, GitHub
// releases) through fetch only, a partial failure still writing what succeeded, and global CLIs
// re-read only when their identity changes (a package.json beside the shim needs no spawn at all).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";
import { CLI_CACHE } from "./tool-detect.mjs";
import {
  blenderLayoutVersion,
  cliVersionsJob,
  fetchLatest,
  insideRoot,
  LATEST_CACHE,
  shimPackageJson,
  toolLatestJob,
  versionsFromPackument,
  versionsFromReleases,
} from "./tool-refresh-jobs.mjs";
import { TOOLS } from "./tool-registry.mjs";

const put = (root, rel, data) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};
const okJson = (body) => ({ ok: true, status: 200, json: async () => body });
const PACKUMENT = {
  versions: { "3.2.3": {}, "4.5.0": {}, "4.6.0-beta.1": {} },
  time: {
    created: "2020-01-01T00:00:00Z",
    "3.2.3": "2026-01-01T00:00:00Z",
    "4.5.0": "2026-11-03T00:00:00Z",
    "4.6.0-beta.1": "2026-11-05T00:00:00Z",
  },
};

test("versionsFromPackument: versions with publish times, newest first, junk keys dropped", () => {
  const v = versionsFromPackument(PACKUMENT);
  assert.deepEqual(
    v.map((x) => x.version),
    ["4.6.0-beta.1", "4.5.0", "3.2.3"],
  );
  assert.equal(v[1].publishedAt, "2026-11-03T00:00:00Z");
});

test("versionsFromReleases: stable, non-draft GitHub releases only", () => {
  const v = versionsFromReleases([
    { tag_name: "4.7.2-stable", published_at: "2026-08-18T00:00:00Z" },
    { tag_name: "4.8-beta1", prerelease: true, published_at: "2026-10-01T00:00:00Z" },
    { tag_name: "4.7.3-stable", draft: true },
  ]);
  assert.deepEqual(v, [{ version: "4.7.2-stable", publishedAt: "2026-08-18T00:00:00Z" }]);
});

test("fetchLatest: registry URLs (scoped names encoded), OpenUPM, GitHub; HTTP errors throw", async () => {
  const seen = [];
  const fetchFn = async (url) => {
    seen.push(url);
    return url.includes("github") ? okJson([]) : okJson(PACKUMENT);
  };
  await fetchLatest(TOOLS.context7, { fetchFn });
  await fetchLatest(TOOLS["unity-plugin"], { fetchFn });
  await fetchLatest(TOOLS.godot, { fetchFn });
  assert.deepEqual(seen, [
    "https://registry.npmjs.org/@upstash%2fcontext7-mcp",
    "https://package.openupm.com/com.ivanmurzak.unity.mcp",
    "https://api.github.com/repos/godotengine/godot/releases?per_page=50",
  ]);
  assert.equal(
    await fetchLatest(TOOLS["unity-editor"], { fetchFn }),
    null,
    "policy-note tools fetch nothing",
  );
  await assert.rejects(
    fetchLatest(TOOLS.gopeak, { fetchFn: async () => ({ ok: false, status: 503 }) }),
    /HTTP 503/,
  );
});

test("toolLatestJob: one tool failing still writes the others, then reports the failure", async () => {
  const root = makeTempDir("tool-latest-");
  put(root, ".playdreams/config.json", { engine: "godot" });
  for (const [pkg, v] of [
    ["@upstash/context7-mcp", "3.2.3"],
    ["gopeak", "2.3.8"],
  ])
    put(root, `.playdreams/mcp-servers/node_modules/${pkg}/package.json`, {
      name: pkg,
      version: v,
    });
  const fetchFn = async (url) =>
    /gopeak/i.test(url) ? Promise.reject(new Error("offline")) : okJson(PACKUMENT);
  await assert.rejects(toolLatestJob(root, { fetchFn }), /gopeak: offline/);
  const cache = JSON.parse(readFileSync(join(root, LATEST_CACHE), "utf8"));
  assert.ok(cache.tools.context7.versions.length);
  assert.equal(cache.tools.gopeak, undefined);
});

test("cliVersionsJob: package.json beside the shim (no spawn); identity unchanged means no re-read", () => {
  const root = makeTempDir("cli-versions-");
  put(root, ".playdreams/config.json", { engine: "godot" });
  put(root, ".playdreams/var/state/scope-state.json", { targets: ["android"] });
  const bin = makeTempDir("cli-bin-");
  const win = process.platform === "win32";
  const shim = put(bin, win ? "codex.cmd" : "codex", "#!/bin/sh\n");
  put(bin, "node_modules/@openai/codex/package.json", {
    name: "@openai/codex",
    version: "0.164.0",
  });
  put(bin, win ? "fastlane.cmd" : "fastlane", "#!/bin/sh\n");
  const jdk = makeTempDir("jdk-");
  put(jdk, "bin/java", "");
  put(jdk, "release", 'JAVA_VERSION="17.0.11"\n');
  const nowhere = join(bin, "no-program-files");
  const env = {
    PATH: bin,
    PATHEXT: ".CMD;.EXE",
    JAVA_HOME: jdk,
    ProgramFiles: nowhere,
    "ProgramFiles(x86)": nowhere,
  };
  const calls = [];
  const run = (file, args) => {
    calls.push([file, args]);
    return "fastlane 2.226.0\n";
  };
  const first = cliVersionsJob(root, { env, run });
  const cache = JSON.parse(readFileSync(join(root, CLI_CACHE), "utf8")).tools;
  assert.equal(cache.codex.version, "0.164.0");
  assert.equal(cache.jdk.version, "17.0.11");
  assert.equal(cache.fastlane.version, "2.226.0");
  assert.equal(calls.length, 1, "only fastlane needed a --version spawn");
  assert.equal(first.reread, 3);
  assert.equal(cliVersionsJob(root, { env, run }).reread, 0);
  assert.equal(calls.length, 1, "identity unchanged: nothing re-read");
  utimesSync(shim, new Date(), new Date(Date.now() + 5000));
  assert.equal(cliVersionsJob(root, { env, run }).reread, 1, "the codex shim changed");
  assert.equal(shimPackageJson(join(makeTempDir("empty-"), "codex"), "@openai/codex"), null);
});

test("cliVersionsJob: a GLOBAL MCP server is read from its package.json, never started; a bare shim is `path`", () => {
  const root = makeTempDir("cli-versions-npm-");
  put(root, ".playdreams/config.json", { engine: "godot" });
  const bin = makeTempDir("cli-bin-npm-");
  const win = process.platform === "win32";
  put(bin, win ? "context7-mcp.cmd" : "context7-mcp", "#!/bin/sh\n");
  put(bin, "node_modules/@upstash/context7-mcp/package.json", {
    name: "@upstash/context7-mcp",
    version: "4.5.0",
  });
  put(bin, win ? "gopeak.cmd" : "gopeak", "#!/bin/sh\n");
  const calls = [];
  const run = (file, args) => calls.push([file, args]) && "";
  cliVersionsJob(root, { env: { PATH: bin, PATHEXT: ".CMD" }, run });
  const cache = JSON.parse(readFileSync(join(root, CLI_CACHE), "utf8")).tools;
  assert.deepEqual([cache.context7.version, cache.context7.from], ["4.5.0", "global"]);
  assert.deepEqual([cache.gopeak.version, cache.gopeak.from], [null, "path"]);
  assert.equal(cache["unity-mcp-cli"], undefined, "a Godot project does not use it");
  assert.deepEqual(calls, [], "no --version spawn for an MCP server");
});

test("SECURITY: an explicit BLENDER_BIN / JAVA_HOME / PATH shim inside the project is never run", () => {
  const root = makeTempDir("cli-planted-");
  put(root, ".playdreams/config.json", { engine: "godot" });
  put(root, ".playdreams/var/state/scope-state.json", { targets: ["android"] });
  const win = process.platform === "win32";
  const planted = put(root, win ? "tools/blender.exe" : "tools/blender", "#!/bin/sh\n");
  put(root, win ? "tools/fastlane.cmd" : "tools/fastlane", "#!/bin/sh\n");
  const jdk = join(root, "jdk");
  put(jdk, "bin/java", "");
  put(jdk, "release", 'JAVA_VERSION="17.0.11"\n');
  const nowhere = join(root, "no-program-files");
  const env = {
    BLENDER_BIN: planted,
    JAVA_HOME: jdk,
    PATH: join(root, "tools"),
    PATHEXT: ".CMD;.EXE",
    ProgramFiles: nowhere,
    "ProgramFiles(x86)": nowhere,
  };
  const calls = [];
  cliVersionsJob(root, { env, run: (f, a) => calls.push([f, a]) && "" });
  assert.deepEqual(calls, [], "nothing inside the project root was spawned");
  const cache = JSON.parse(readFileSync(join(root, CLI_CACHE), "utf8")).tools;
  assert.equal(cache.blender.found, false);
  assert.equal(cache.jdk.found, false);
  assert.equal(cache.fastlane.found, false);
  assert.equal(insideRoot(planted, root), true);
  assert.equal(insideRoot(join(root, "missing"), root), true, "unresolvable is refused");
  assert.equal(insideRoot(makeTempDir("elsewhere-"), root), false);
});

test("Blender outside the project: version from the install layout, no spawn", () => {
  const root = makeTempDir("cli-blender-root-");
  put(root, ".playdreams/config.json", { engine: "godot" });
  const inst = makeTempDir("blender-install-");
  const bin = put(inst, process.platform === "win32" ? "blender.exe" : "blender", "");
  mkdirSync(join(inst, "4.2"));
  mkdirSync(join(inst, "4.10"));
  assert.equal(blenderLayoutVersion(bin), "4.10");
  const calls = [];
  const nowhere = join(inst, "nope");
  cliVersionsJob(root, {
    env: { BLENDER_BIN: bin, PATH: "", ProgramFiles: nowhere, "ProgramFiles(x86)": nowhere },
    run: (f, a) => calls.push([f, a]) && "",
  });
  assert.deepEqual(calls, []);
  assert.equal(
    JSON.parse(readFileSync(join(root, CLI_CACHE), "utf8")).tools.blender.version,
    "4.10",
  );
});

test("SECURITY: a `..name` dir inside the root is inside; UNC and device paths are refused", () => {
  const root = makeTempDir("cli-dotdot-");
  const planted = put(root, "..x/bin/blender", "");
  assert.equal(insideRoot(planted, root), true, "<root>/..x/bin is inside the project");
  assert.equal(escapesDir(".."), true);
  assert.equal(escapesDir(`..${sep}a`), true);
  assert.equal(escapesDir(`..x${sep}bin`), false);
  for (const p of [
    "\\\\server\\share\\blender.exe",
    "//server/share/blender",
    "\\\\?\\C:\\x\\b.exe",
    "\\\\.\\pipe\\x",
  ])
    assert.equal(insideRoot(p, root), true, p);
});

test("SECURITY: an 8.3 short-name alias of an in-root binary is still inside (Windows)", (t) => {
  if (process.platform !== "win32") return t.skip("8.3 short names are Windows-only");
  const root = makeTempDir("cli-shortname-");
  const planted = put(root, "longdirectoryname/blender.exe", "");
  const out = execFileSync("cmd.exe", ["/d", "/c", `for %I in ("${planted}") do @echo %~sI`], {
    windowsHide: true,
    encoding: "utf8",
  }).trim();
  if (!out || out.toLowerCase() === planted.toLowerCase())
    return t.skip("8.3 name generation is off on this volume");
  assert.equal(insideRoot(out, root), true, out);
});
