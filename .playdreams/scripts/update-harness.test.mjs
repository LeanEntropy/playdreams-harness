import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashContent, SEED_HASHES_PATH } from "./install-into.mjs";
import { signDoc } from "./lib/compat-sign.mjs";
import { recordEntryScriptRun } from "./lib/pipeline-event.mjs";
import { buildManifestDoc } from "./lib/release-manifest.mjs";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { UPDATE_LOCK } from "./lib/update-lock.mjs";
import { signFakeSource } from "./lib/update-release-testkit.mjs";
import {
  adoptSidecars,
  cleanlinessDecision,
  compareVersions,
  DEFAULT_HARNESS_REPO,
  doctrineNudge,
  fetchSource,
  formattingOnlyPaths,
  mcpNeedsSidecar,
  readUpdateSource,
  resolveSource,
  runUpdate,
} from "./update-harness.mjs";

// --- pure helpers ---

const foreign = "https://evil.example/x.git";
const stamped = "https://github.com/example/harness.git";
const template = ".playdreams/template-manifest.json";
const envelope = ".playdreams/release-manifest.json";
const pins = ".playdreams/update-keys.json";
const stampPath = ".playdreams/update-source.json";
const marker = ".playdreams/harness-version.json";
const asset = "bundle/sub/data.txt";
const entry = ".playdreams/scripts/install-into.mjs";

function releaseFixture(mode, { pinned = mode !== "NO_KEYS" } = {}) {
  const cwd = makeTempDir("update-target-");
  const cacheDir = makeTempDir("update-source-");
  const logs = [],
    seen = [],
    calls = [];
  const put = (root, rel, data) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof data === "string" ? data : JSON.stringify(data));
  };
  const owner = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const pin = (keyId, key) => ({
    format: "pd-update-keys/1",
    keys: [{ keyId, alg: "ed25519", publicKey: key.publicKey.export({ format: "jwk" }).x }],
  });
  put(cwd, template, { templateVersion: "1.9.0" });
  put(cwd, stampPath, { repo: stamped, distribution: "dev" });
  put(cwd, marker, { version: "1.9.0", source: foreign });
  if (pinned) put(cwd, pins, pin("owner", owner));
  function clone() {
    const version = mode === "ROLLBACK" ? "1.8.9" : "1.10.0";
    put(cacheDir, template, {
      templateVersion: mode === "wrong-version" ? "1.0.0" : version,
      managed: { directories: ["bundle/"], files: [pins, stampPath] },
    });
    put(cacheDir, stampPath, { repo: "https://github.com/fork/repo", distribution: "public" });
    put(cacheDir, asset, "verified bytes");
    put(cacheDir, pins, pin("other", other));
    // The updater imports these even if managed.files omits them.
    put(
      cacheDir,
      entry,
      `import { copyFileSync, existsSync } from "node:fs";
      import { join } from "node:path";
      export function install({sourceRoot, targetRoot}) {
        for (const rel of ["${pins}", "${stampPath}"]) {
          if (existsSync(join(sourceRoot, rel))) copyFileSync(join(sourceRoot, rel), join(targetRoot, rel));
        }
        copyFileSync(join(sourceRoot, "${asset}"), join(targetRoot, "installed.txt"));
        return ${JSON.stringify(emptyReport())};
      }
      export function pruneObsoleteTemplates() { return {pruned: []}; }`,
    );
    const mcp = ".playdreams/scripts/mcp-build.mjs";
    put(cacheDir, mcp, "export const buildMcpConfig = () => ({});");
    const files = [template, pins, stampPath, entry, mcp, asset];
    const doc = buildManifestDoc(cacheDir, { version, files, distribution: "dev" });
    if (mode === "NOT_LISTED") delete doc.files[asset];
    if (mode === "unlisted-entry") delete doc.files[entry];
    const env =
      mode === "UNTRUSTED_KEY"
        ? signDoc(doc, { keyId: "other", privateKey: other.privateKey })
        : signDoc(doc, { keyId: "owner", privateKey: owner.privateKey });
    if (mode === "BAD_SIGNATURE") env.sig = "AAAA";
    if (mode !== "UNSIGNED") put(cacheDir, envelope, mode === "plain" ? doc : env);
    if (mode === "HASH_MISMATCH") put(cacheDir, asset, "changed");
  }
  const gitRunner = (args) => {
    calls.push(args);
    if (args[0] === "checkout" || args[0] === "clone") clone();
    return args[0] === "rev-parse" ? "commit" : "";
  };
  const opts = {
    cwd,
    cacheDir,
    gitRunner,
    log: (m) => logs.push(m),
    reconcileEnvFn: null,
    importFn: fetchedInstaller(seen, []),
    resolve: true,
  };
  return { opts, seen, logs, calls, clone };
}

for (const mode of [
  "UNTRUSTED_KEY",
  "UNSIGNED",
  "BAD_SIGNATURE",
  "HASH_MISMATCH",
  "NOT_LISTED",
  "ROLLBACK",
  "unlisted-entry",
  "wrong-version",
]) {
  test(`runUpdate refuses ${mode} before any fetched import`, async () => {
    const { opts, seen, logs, calls } = releaseFixture(mode);
    const result = await runUpdate({ ...opts, force: true });
    assert.deepEqual(seen, [], "no fetched imports");
    assert.equal(result.ok, false);
    assert.ok(calls.flat().includes(stamped));
    assert.ok(!calls.flat().includes(foreign));
    assert.match(logs.join("\n"), /WARNING.*recorded source/i);
    assert.doesNotMatch(logs.join("\n"), /--allow-unsigned/);
    assert.match(logs.join("\n"), /docs\/updating-and-removing\.md § Signed updates/);
    assert.ok(logs.includes(`[update] Source: ${stamped} (stamped)`));
    assert.match(
      logs.join("\n"),
      new RegExp(
        mode === "unlisted-entry"
          ? "NOT_LISTED"
          : mode === "wrong-version"
            ? "HASH_MISMATCH"
            : mode,
      ),
    );
  });
}

// Signing is DORMANT while no key is pinned: updates install as before signing existed.
for (const mode of ["UNSIGNED", "plain", "UNTRUSTED_KEY", "BAD_SIGNATURE"]) {
  test(`no pinned key: runUpdate installs a ${mode} release without an override or warnings`, async () => {
    const { opts, seen, logs } = releaseFixture(mode, { pinned: false });
    const importFn = (url) => {
      seen.push(url);
      return import(url);
    };
    const result = await runUpdate({ ...opts, force: true, resolve: false, importFn });
    assert.equal(result.ok, true, logs.join("\n"));
    assert.ok(seen.length > 0, "the fetched installer ran");
    assert.equal(readFileSync(join(opts.cwd, "installed.txt"), "utf8"), "verified bytes");
    assert.equal(JSON.parse(readFileSync(join(opts.cwd, marker))).version, "1.10.0");
    const text = logs.join("\n");
    assert.match(text, /Release signing is off \(no publisher key pinned\)/);
    assert.doesNotMatch(text, /--allow-unsigned|NO_KEYS|integrity is NOT checked/);
    // A pin shipped by the official source arrives with the update and turns signing on.
    assert.equal(
      readFileSync(join(opts.cwd, pins), "utf8"),
      readFileSync(join(opts.cacheDir, pins), "utf8"),
    );
  });
}

for (const mode of ["HASH_MISMATCH", "NOT_LISTED", "ROLLBACK", "unlisted-entry", "wrong-version"]) {
  test(`no pinned key: runUpdate still refuses ${mode} before any fetched import`, async () => {
    const { opts, seen, logs } = releaseFixture(mode, { pinned: false });
    const result = await runUpdate({ ...opts, force: true });
    assert.equal(result.ok, false);
    assert.deepEqual(seen, [], "no fetched imports");
    const want = { "unlisted-entry": "NOT_LISTED", "wrong-version": "HASH_MISMATCH" }[mode] ?? mode;
    assert.match(logs.join("\n"), new RegExp(`\\[update\\] ${want}:`));
    assert.doesNotMatch(logs.join("\n"), /--allow-unsigned/);
  });
}

test("pinning a key is the switch: the same unsigned release is refused pinned, installed unpinned", async () => {
  const { opts, seen, logs } = releaseFixture("UNSIGNED");
  assert.equal((await runUpdate({ ...opts, force: true })).ok, false);
  assert.match(logs.join("\n"), /\[update\] UNSIGNED:/);
  assert.deepEqual(seen, []);
  writeFileSync(join(opts.cwd, pins), '{"format":"pd-update-keys/1","keys":[]}');
  logs.length = 0;
  const res = await runUpdate({ ...opts, force: true, resolve: false });
  assert.equal(res.ok, true, logs.join("\n"));
  assert.doesNotMatch(logs.join("\n"), /UNSIGNED/);
});

test("runUpdate refuses an explicit foreign URL even with a signature override", async () => {
  const { opts, calls, seen, logs } = releaseFixture();
  const res = await runUpdate({ ...opts, sourceFlag: foreign, allowUnsigned: true });
  assert.equal(res.ok, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(seen, []);
  assert.doesNotMatch(logs.join("\n"), /--allow-unsigned/);
  assert.match(logs.join("\n"), /--source.*github\.com/i);
});

test("a deleted signed directory member blocks even a preview", async () => {
  const { opts, seen, logs, clone } = releaseFixture();
  clone();
  unlinkSync(join(opts.cacheDir, asset));
  const result = await runUpdate({ ...opts, sourceFlag: opts.cacheDir, dryRun: true });
  assert.deepEqual(seen, []);
  assert.equal(result.ok, false);
  assert.match(logs.join("\n"), /HASH_MISMATCH/);
});

test("CLI --allow-unsigned accepts a plain manifest only when explicitly requested", () => {
  const { opts, clone } = releaseFixture("plain");
  clone();
  const script = fileURLToPath(new URL("./update-harness.mjs", import.meta.url));
  const cli = (...args) =>
    execFileSync(process.execPath, [script, ...args], {
      cwd: opts.cwd,
      env: spawnEnvForTests(),
      encoding: "utf8",
      windowsHide: true,
      stdio: "pipe",
    });
  assert.match(cli("--help"), /--source[\s\S]+--allow-unsigned/);
  const args = ["--dry-run", "--source", opts.cacheDir];
  assert.throws(
    () => cli(...args),
    (err) => err.status === 1 && /UNSIGNED/.test(err.stdout),
  );
  assert.match(cli(...args, "--allow-unsigned"), /WARNING.*--allow-unsigned.*signature/i);
});

test("runUpdate applies a signed release using only verified bytes from the shared cache", async () => {
  const { opts, logs } = releaseFixture();
  const res = await runUpdate({
    ...opts,
    sourceFlag: stamped,
    resolve: false,
    importFn: (url) => {
      writeFileSync(join(opts.cacheDir, asset), "changed after verification");
      return import(url);
    },
  });
  assert.equal(res.ok, true, logs.join("\n"));
  assert.ok(logs.includes(`[update] Source: ${stamped} (explicit)`));
  assert.equal(readFileSync(join(opts.cwd, "installed.txt"), "utf8"), "verified bytes");
  assert.equal(JSON.parse(readFileSync(join(opts.cwd, marker))).version, "1.10.0");
});

test("local override checks hashes when available; only the override downgrades", async () => {
  for (const mode of [
    "plain",
    "UNTRUSTED_KEY",
    "HASH_MISMATCH",
    "NOT_LISTED",
    "ROLLBACK",
    "UNSIGNED",
  ]) {
    const { opts, clone, logs, seen } = releaseFixture(mode);
    clone();
    const local = { ...opts, sourceFlag: opts.cacheDir, force: true };
    const allowed = ["plain", "UNTRUSTED_KEY", "ROLLBACK", "UNSIGNED"].includes(mode);
    const result = await runUpdate({ ...local, allowUnsigned: true });
    assert.equal(result.ok, allowed, mode);
    assert.ok(logs.includes(`[update] Source: ${opts.cacheDir} (explicit)`));
    assert.match(logs.join("\n"), /WARNING.*--allow-unsigned.*signature/i);
    if (mode === "UNSIGNED")
      assert.match(logs.join("\n"), /no release manifest: file integrity is NOT checked/);
    if (mode === "ROLLBACK")
      assert.match(
        logs.join("\n"),
        /WARNING: downgrading from 1\.9\.0 to 1\.8\.9 \(--allow-unsigned\)/,
      );
    if (allowed) {
      assert.doesNotMatch(readFileSync(join(opts.cwd, marker), "utf8"), /unsigned/i);
      seen.length = 0;
      logs.length = 0;
      if (mode === "ROLLBACK") {
        // Back on the newer release, so the same older tree is a downgrade again.
        const stamp = JSON.parse(readFileSync(join(opts.cwd, marker), "utf8"));
        writeFileSync(join(opts.cwd, marker), JSON.stringify({ ...stamp, version: "1.9.0" }));
      }
      assert.equal((await runUpdate(local)).ok, false);
      // A verified run never goes backwards.
      if (mode === "ROLLBACK") assert.match(logs.join("\n"), /\[update\] ROLLBACK:/);
    }
    assert.deepEqual(seen, []);
  }
});

for (const recorded of [stamped, null]) {
  test(`unsigned fork keeps pins and ${recorded ? "recorded" : "stamped"} source, then plain update refuses`, async () => {
    const { opts, logs, clone, seen } = releaseFixture("UNTRUSTED_KEY");
    clone();
    writeFileSync(join(opts.cwd, marker), JSON.stringify({ version: "1.9.0", source: recorded }));
    const read = (rel) => readFileSync(join(opts.cwd, rel), "utf8");
    const before = [pins, stampPath].map(read);
    const res = await runUpdate({
      ...opts,
      allowUnsigned: true,
      sourceFlag: opts.cacheDir,
      importFn: undefined,
      resolve: false,
    });
    assert.equal(res.ok, true, logs.join("\n"));
    assert.equal(read("installed.txt"), "verified bytes");
    assert.deepEqual([pins, stampPath].map(read), before);
    assert.equal(JSON.parse(read(marker)).source, stamped);
    assert.match(logs.join("\n"), /kept.*update-keys\.json/i);
    logs.length = 0;
    assert.equal((await runUpdate(opts)).ok, false);
    assert.deepEqual(seen, []);
    assert.ok(logs.includes(`[update] Source: ${stamped} (recorded)`));
    assert.match(logs.join("\n"), /UNTRUSTED_KEY/);
  });
}

test("unchanged commit needs neither keys nor fetched imports", async () => {
  const { opts, logs, seen } = releaseFixture("NO_KEYS");
  writeFileSync(join(opts.cwd, marker), JSON.stringify({ version: "1.9.0", commit: "commit" }));
  assert.equal((await runUpdate(opts)).upToDate, true);
  assert.deepEqual(seen, []);
  assert.match(logs.join("\n"), /Already up to date \(v1\.9\.0\)/);
  assert.doesNotMatch(logs.join("\n"), /NO_KEYS/);
});

test("readUpdateSource: stamped repo, legacy fallback, invalid stamp ignored", () => {
  const fsOf = (text) => ({
    readFileSync: () => {
      if (text == null) throw new Error("ENOENT");
      return text;
    },
  });
  const pub = '{"distribution":"public","repo":"https://github.com/o/r.git","private":false}';
  assert.deepEqual(readUpdateSource("/p", { fsLike: fsOf(pub) }), {
    repo: "https://github.com/o/r.git",
    distribution: "public",
    private: false,
  });
  const legacy = { repo: DEFAULT_HARNESS_REPO, distribution: "legacy", private: true };
  assert.deepEqual(readUpdateSource("/p", { fsLike: fsOf(null) }), legacy);
  assert.deepEqual(readUpdateSource("/p", { fsLike: fsOf('{"repo":"file:///evil"}') }), legacy);
  assert.deepEqual(resolveSource({}, null, "https://github.com/o/r.git"), {
    kind: "git",
    value: "https://github.com/o/r.git",
  });
  assert.deepEqual(resolveSource({}, { source: "/clone" }, "https://github.com/o/r.git"), {
    kind: "local",
    value: "/clone",
  });
});

test("fetchSource: an existing cache is re-pointed at the source before fetching", () => {
  const calls = [];
  const gitRunner = (args) => {
    calls.push(args.join(" "));
    return "";
  };
  const fsLike = { existsSync: () => true, mkdirSync: () => {} };
  fetchSource({ kind: "git", value: "https://github.com/o/r.git" }, "/cache", {
    gitRunner,
    fsLike,
  });
  assert.equal(calls[0], "remote set-url origin https://github.com/o/r.git");
  assert.ok(calls[1].startsWith("ls-remote --tags"));
});

test("compareVersions: same commit = up-to-date unless force", () => {
  assert.equal(compareVersions("abc", "abc", false), "up-to-date");
  assert.equal(compareVersions("abc", "abc", true), "update");
  assert.equal(compareVersions("old", "new", false), "update");
  assert.equal(compareVersions(null, "new", false), "update"); // first run
});

test("resolveSource: flag > recorded > default; git vs local detected", () => {
  assert.deepEqual(resolveSource({ sourceFlag: "/x" }, { source: "/y" }), {
    kind: "local",
    value: "/x",
  });
  assert.deepEqual(resolveSource({}, { source: "/y" }), { kind: "local", value: "/y" });
  assert.deepEqual(resolveSource({}, null), { kind: "git", value: DEFAULT_HARNESS_REPO });
  assert.deepEqual(resolveSource({}, { source: "https://x/y.git" }), {
    kind: "git",
    value: DEFAULT_HARNESS_REPO,
  });
  for (const sourceFlag of [
    "git@h:o/r.git",
    "ssh://github.com/o/r",
    "http://github.com/o/r",
    "file:///local",
    "git://host/repo",
    "https://github.com.evil.example/o/r",
    "host:org/repo",
  ])
    assert.equal(resolveSource({ sourceFlag, log: () => {} }, null), null);
  assert.deepEqual(resolveSource({}, { source: stamped }), { kind: "git", value: stamped });
  assert.deepEqual(resolveSource({ sourceFlag: "C:/clone" }), { kind: "local", value: "C:/clone" });
});

test("cleanlinessDecision", () => {
  assert.equal(cleanlinessDecision({ isGit: true, dirty: false, force: false }), "go");
  assert.equal(cleanlinessDecision({ isGit: true, dirty: true, force: false }), "block");
  assert.equal(cleanlinessDecision({ isGit: true, dirty: true, force: true }), "go");
  assert.equal(cleanlinessDecision({ isGit: false, dirty: false, force: false }), "warn-go");
});

function remoteFetch(tags, { cached = false, ref } = {}) {
  const calls = [];
  const logs = [];
  fetchSource({ kind: "git", value: stamped }, "/cache", {
    fsLike: { existsSync: () => cached, mkdirSync() {} },
    gitRunner(args) {
      calls.push(args.join(" "));
      return args[0] === "ls-remote" ? tags.map((t) => `abc\trefs/tags/${t}`).join("\r\n") : "";
    },
    log: (line) => logs.push(line),
    ref,
  });
  return { calls, logs };
}

test("fetchSource: fetch the newest stable semver tag in fresh and existing caches", () => {
  for (const cached of [false, true]) {
    const { calls } = remoteFetch(["v1.10.0", "v1.9.0", "v1.10.0^{}", "v2.0.0-rc1", "v3.0"], {
      cached,
    });
    assert.ok(
      calls.some((c) => c.startsWith("ls-remote --tags")),
      calls.join(),
    );
    assert.ok(calls.includes("fetch --depth 1 origin tag v1.10.0"), calls.join());
    assert.ok(calls.at(-1).includes("checkout") && calls.at(-1).includes("FETCH_HEAD"));
    assert.ok(!calls.some((c) => c.includes("main")));
  }
});

test("fetchSource: no release tags logs a fallback to main", () => {
  const { calls, logs } = remoteFetch(["preview", "v1.1.1-beta"]);
  assert.ok(calls.includes("fetch --depth 1 origin main"));
  assert.match(logs.join("\n"), /no release tag.*main/i);
});

test("fetchSource: a development ref bypasses tag discovery", () => {
  const { calls } = remoteFetch(["v1.0.0"], { ref: "dev/test" });
  assert.ok(calls.includes("fetch --depth 1 origin dev/test"));
  assert.ok(!calls.some((c) => c.startsWith("ls-remote")));
  assert.throws(() => remoteFetch([], { ref: "--all" }), /ref/);
});

test("fetchSource: local source returns the path, never runs git", () => {
  const gitRunner = () => {
    throw new Error("git should not run for a local source");
  };
  const out = fetchSource({ kind: "local", value: "C:/clone" }, "/cache", {
    gitRunner,
    fsLike: { existsSync: () => true },
  });
  assert.ok(out.replaceAll("\\", "/").endsWith("C:/clone"));
});

test("mcpNeedsSidecar: only when composed differs from current", () => {
  assert.equal(mcpNeedsSidecar({ a: 1 }, { a: 1 }), false);
  assert.equal(mcpNeedsSidecar({ a: 1 }, { a: 2 }), true);
  assert.equal(mcpNeedsSidecar({ a: 1 }, null), true); // no current → write it
});

test("doctrineNudge fires when doctrine shipped but CLAUDE.md does not import it", () => {
  assert.match(
    doctrineNudge({ doctrinePresent: true, claudeMdImports: false }),
    /migrate-claude-md/,
  );
});

test("doctrineNudge is silent once CLAUDE.md imports the doctrine", () => {
  assert.equal(doctrineNudge({ doctrinePresent: true, claudeMdImports: true }), null);
});

test("doctrineNudge is silent on a track engine (web ships a slim CLAUDE.md, no migration)", () => {
  assert.equal(doctrineNudge({ doctrinePresent: true, claudeMdImports: false, track: {} }), null);
  assert.match(
    doctrineNudge({ doctrinePresent: true, claudeMdImports: false, track: null }),
    /migrate-claude-md/,
  );
});

test("runUpdate: a web-track project gets no /migrate-claude-md nudge; godot still does", async () => {
  for (const engine of ["web", "godot"]) {
    const { fsLike, gitRunner } = fakeProject();
    fsLike._f["proj/.playdreams/config.json"] = JSON.stringify({ engine });
    fsLike._f["proj/.playdreams/harness-doctrine.md"] = "DOCTRINE\n";
    fsLike._f["proj/CLAUDE.md"] = "# G\n\n<!-- TRACK REGION start -->\nslim\n";
    if (engine === "web")
      fsLike._f["proj/.playdreams/engines/web/track.json"] = JSON.stringify({ commands: [] });
    const logs = [];
    await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      log: (m) => logs.push(m),
    });
    const nudge = logs.find((l) => /migrate-claude-md/.test(l));
    if (engine === "web") assert.equal(nudge, undefined, "web: no migrate nudge");
    else assert.ok(nudge, "godot: the migrate nudge is printed");
  }
});

test("doctrineNudge is silent when the doctrine file is absent", () => {
  assert.equal(doctrineNudge({ doctrinePresent: false, claudeMdImports: false }), null);
});

// --- orchestration (fake fs + fake git, local source so no network) ---

function fakeProject({ recordedCommit = "oldcommit", dirty = false } = {}) {
  const RECON = ".claude/commands/reconcile.md";
  const files = {
    // project (cwd = "proj")
    "proj/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.40",
      managed: { files: ["CLAUDE.md", RECON], directories: [] },
    }),
    "proj/.playdreams/config.json": JSON.stringify({ engine: "godot" }),
    "proj/.playdreams/harness-version.json": JSON.stringify({
      version: "1.40",
      commit: recordedCommit,
      source: "SRC",
    }),
    "proj/CLAUDE.md": "hand-edited", // customized
    [`proj/${RECON}`]: "recon-current", // current
    "proj/.mcp.json": '{"mcpServers":{"x":1}}',
    // source (resolved local source = "SRC")
    "SRC/.playdreams/template-manifest.json": JSON.stringify({
      templateVersion: "1.49",
      managed: { files: ["CLAUDE.md", RECON], directories: [] },
    }),
    [SEED_HASHES_PATH.replace(".playdreams", "SRC/.playdreams")]: JSON.stringify({
      "CLAUDE.md": [hashContent("v1")],
      [RECON]: [hashContent("recon-current")],
    }),
    "SRC/CLAUDE.md": "v2-new",
    [`SRC/${RECON}`]: "recon-current",
  };
  signFakeSource(files);
  const norm = (p) => p.replaceAll("\\", "/").replace(/^\.\//, "");
  const fsLike = {
    _f: files,
    readFileSync: (p) => {
      const k = norm(p);
      if (k in files) return files[k];
      throw new Error("ENOENT " + k);
    },
    existsSync: (p) => norm(p) in files,
    mkdirSync: () => {},
    writeFileSync: (p, c) => {
      files[norm(p)] = c;
    },
    readdirSync: () => [],
  };
  const gitRunner = (args) => {
    if (args[0] === "status") return dirty ? " M file" : "";
    if (args[0] === "rev-parse") return "newcommit";
    return "";
  };
  return { fsLike, gitRunner, logs: [] };
}

test("runUpdate: outside Git there is no rollback promise", async () => {
  const { fsLike, logs } = fakeProject();
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    gitRunner: ([cmd]) => {
      if (cmd === "rev-parse" || cmd === "status") throw new Error("not a git repository");
      return "";
    },
  });
  assert.equal(res.ok, true);
  assert.doesNotMatch(logs.join("\n"), /reversible|git checkout/);
  assert.match(logs.join("\n"), /git cannot restore/i);
});

const trackedWrites = [
  ".playdreams/harness-version.json",
  ".playdreams/var/state/update-report.json",
  ".mcp.json.harness-new",
  ".playdreams/scripts/a.mjs",
];
async function rollbackLog({ status = "", force = false, omit, gitError } = {}) {
  const { fsLike, logs } = fakeProject();
  const gitRunner = ([cmd, arg], cwd) => {
    if (cwd === "SRC") return "newcommit";
    if (cmd === gitError) throw new Error("Git probe failed");
    if (cmd === "rev-parse") return "true";
    if (cmd === "status") return status;
    if (cmd === "ls-files" && arg !== "--others")
      return trackedWrites.filter((p) => p !== omit).join("\0") + "\0";
    return "";
  };
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    force,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: overlapInstaller({ copied: [".playdreams/scripts/a.mjs"] }),
  });
  assert.equal(res.ok, true);
  return logs.join("\n");
}

test("runUpdate: only clean, tracked, unforced writes get the checkout advice", async () => {
  assert.match(await rollbackLog(), /This update is reversible: git checkout -- \./);
  for (const opts of [
    { force: true },
    { status: "?? notes.txt" },
    { status: " M .playdreams/var/memory/notes.md" },
    { gitError: "rev-parse" },
    { gitError: "ls-files" },
  ]) {
    const log = await rollbackLog(opts);
    assert.doesNotMatch(log, /reversible|git checkout/);
    assert.match(log, /git cannot restore/i);
  }
});

test("runUpdate: name ignored or untracked installer, sidecar and state writes", async () => {
  for (const omit of trackedWrites) {
    const log = await rollbackLog({ omit });
    assert.doesNotMatch(log, /reversible|git checkout/);
    assert.ok(
      log.split("\n").some((l) => /git cannot restore/i.test(l) && l.includes(omit)),
      log,
    );
  }
});

test("runUpdate: include an ignored file changed by a post-step outside the report", async () => {
  const cwd = makeTempDir("rollback-git-");
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  const put = (p, text) => {
    mkdirSync(dirname(join(cwd, p)), { recursive: true });
    writeFileSync(join(cwd, p), text);
  };
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "test");
  git("config", "user.email", "t@t");
  git("config", "commit.gpgsign", "false");
  const files = {
    ".gitignore": "local.txt\n.playdreams/var/tool-currency/\n",
    ".playdreams/template-manifest.json": "{}",
    ".playdreams/harness-version.json": "{}",
    ".playdreams/var/state/update-report.json": "{}",
    ".mcp.json": '{"mcpServers":{}}',
  };
  for (const [p, text] of Object.entries(files)) put(p, text);
  put("local.txt", "before");
  put(".git/message", "fixture");
  git("add", "-f", "--", ...Object.keys(files));
  git("commit", "-q", "-F", ".git/message", "--", ...Object.keys(files));
  const sourceFlag = makeTempDir("rollback-source-");
  mkdirSync(join(sourceFlag, ".playdreams"));
  writeFileSync(join(sourceFlag, ".playdreams/template-manifest.json"), '{"templateVersion":"2"}');
  writeFileSync(
    join(sourceFlag, envelope),
    JSON.stringify(
      buildManifestDoc(sourceFlag, {
        version: "2",
        distribution: "dev",
        files: [template],
      }),
    ),
  );
  const logs = [];
  const res = await runUpdate({
    cwd,
    sourceFlag,
    allowUnsigned: true,
    importFn: fetchedInstaller([], []),
    reconcileEnvFn: null,
    gitRunner: (args, root) => (root === cwd ? git(...args) : "newcommit"),
    afterUpdate: () => put("local.txt", "after"),
    log: (m) => logs.push(m),
  });
  assert.equal(res.ok, true);
  assert.doesNotMatch(logs.join("\n"), /reversible|git checkout/);
  assert.match(logs.join("\n"), /Git cannot restore.*local\.txt/);
});

test("runUpdate: clean project, newer version → installs, sidecars customized, records state", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.report.customized, ["CLAUDE.md"]);
  assert.equal(fsLike._f["proj/CLAUDE.md.harness-new"], "v2-new", "sidecar written");
  assert.equal(fsLike._f["proj/CLAUDE.md"], "hand-edited", "user file untouched");
  const state = JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]);
  assert.equal(state.version, "1.49");
  assert.equal(state.commit, "newcommit");
  assert.ok(
    logs.some((l) => /Restart Claude Code/.test(l)),
    "restart reminder printed",
  );
  assert.ok(res.sidecars.includes("CLAUDE.md.harness-new"));
});

test("runUpdate: survives a MISSING env-sync (the bootstrap deadlock) — still installs + records state", async () => {
  // A pre-fix project whose updater can't load env-sync.mjs: simulate the module being absent
  // (reconcileEnvFn = null). The updater MUST still run end-to-end (so it can ship the missing
  // module), just skipping the .env reconcile — never crash.
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    reconcileEnvFn: null,
  });
  assert.equal(res.ok, true, "update completes despite missing env-sync");
  const state = JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]);
  assert.equal(state.version, "1.49");
  assert.deepEqual(
    state.envKeysSeen,
    [],
    "envKeysSeen falls back to [] when reconcile is unavailable",
  );
});

test("runUpdate: model-router.mjs is install()'s alone: the updater writes no sidecar for it", async () => {
  // Its cases (converted, kept, refreshed, CRLF only) run the real install(): lib/routing-convert.test.mjs.
  const { fsLike, gitRunner } = fakeProject();
  const ROUTER = ".playdreams/scripts/model-router.mjs";
  const mine = "export const TIERS = { implement: 'sonnet' };\n";
  fsLike._f[`proj/${ROUTER}`] = mine;
  fsLike._f[`SRC/${ROUTER}`] = "export const TIERS = { implement: 'opus' };\n";
  signFakeSource(fsLike._f);
  const res = await runUpdate({ cwd: "proj", fsLike, gitRunner, sourceFlag: "SRC", log: () => {} });
  assert.equal(res.ok, true);
  assert.equal(fsLike._f[`proj/${ROUTER}`], mine);
  assert.ok(!(`proj/${ROUTER}.harness-new` in fsLike._f));
  assert.ok(!res.sidecars.includes(`${ROUTER}.harness-new`));
});

test("runUpdate: dirty tree blocks without --force", async () => {
  const { fsLike, gitRunner } = fakeProject({ dirty: true });
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
  });
  assert.equal(res.ok, false);
  assert.ok(logs.some((l) => /BLOCKED/.test(l)));
  assert.ok(!("proj/CLAUDE.md.harness-new" in fsLike._f), "nothing written when blocked");
});

test("runUpdate: same commit → up-to-date, no changes", async () => {
  const { fsLike, gitRunner } = fakeProject({ recordedCommit: "newcommit" });
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
  });
  assert.equal(res.upToDate, true);
  assert.ok(logs.some((l) => /Already up to date/.test(l)));
});

const HELD = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";

test("runUpdate: a held file is listed by the update and by every repeat run until it is gone", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const run = async () => {
    const logs = [];
    const res = await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      log: (m) => logs.push(m),
      importFn: async (url) => {
        if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
        return {
          install: () => {
            fsLike._f[`proj/${HELD}.harness-new`] = "new";
            fsLike._f[`proj/${template}`] = fsLike._f[`SRC/${template}`]; // as install() does
            const held = { file: HELD, dependsOn: ["x.mjs"], missing: ["y"] };
            return { ...emptyReport(), heldWithDependency: [held] };
          },
          pruneObsoleteTemplates: () => ({ pruned: [] }),
        };
      },
    });
    return { res, log: logs.join("\n") };
  };
  assert.ok((await run()).log.includes(`${HELD}.harness-new`), "the update names it");
  const again = await run();
  assert.equal(again.res.upToDate, true);
  assert.match(again.log, /Already up to date/);
  assert.ok(again.log.includes(`${HELD}.harness-new`), again.log);
  assert.match(again.log, /resolve-sidecars\.mjs/);
  delete fsLike._f[`proj/${HELD}.harness-new`];
  assert.doesNotMatch((await run()).log, /harness-new/);
});

// harness-version.json is untracked: after a Git rollback it still names the update taken back.
test("runUpdate: after a Git rollback the same update is offered again, from the tracked version", async () => {
  const { fsLike, gitRunner } = fakeProject({ recordedCommit: "newcommit" });
  const VERSION = "proj/.playdreams/harness-version.json";
  fsLike._f[`proj/${template}`] = JSON.stringify({ templateVersion: "1.40" });
  fsLike._f[VERSION] = JSON.stringify({ version: "1.49", commit: "newcommit", source: "SRC" });
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
  });
  assert.equal(res.ok, true, logs.join("\n"));
  assert.notEqual(res.upToDate, true);
  assert.match(logs.join("\n"), /rollback/i);
  assert.ok(logs.some((l) => l.startsWith("[update] v1.40 -> v1.49")));
  const state = JSON.parse(fsLike._f[VERSION]);
  assert.equal(state.commit, "newcommit");
  assert.equal(state.previousVersion, "1.40");
  assert.equal(state.previousCommit, null, "the newer commit is no merge base for the older files");
});

test("runUpdate: a rolled-back project is judged by its tracked version, not refused as a downgrade", async () => {
  const { opts, logs } = releaseFixture("signed");
  const put = (rel, v) => writeFileSync(join(opts.cwd, rel), JSON.stringify(v));
  // Rolled back from a release NEWER than the one offered (1.10.0) to 1.9.0.
  put(marker, { version: "1.11.0", commit: "other", source: stamped });
  const res = await runUpdate({ ...opts, resolve: false });
  assert.equal(res.ok, true, logs.join("\n"));
  assert.doesNotMatch(logs.join("\n"), /STOPPED|ROLLBACK|older than/);
  assert.ok(logs.some((l) => l.startsWith("[update] v1.9.0 -> v1.10.0")));
});

test("runUpdate: not a harness project → ok:false", async () => {
  const fsLike = {
    readFileSync: () => {
      throw new Error("x");
    },
    existsSync: () => false,
    writeFileSync: () => {},
    mkdirSync: () => {},
    readdirSync: () => [],
  };
  const res = await runUpdate({ cwd: "nope", fsLike, gitRunner: () => "", log: () => {} });
  assert.equal(res.ok, false);
});

// --- the bootstrap: the installer must come from the tree it installs FROM ---

const emptyReport = () => ({
  copied: [],
  unchanged: [],
  skipped: [],
  refreshed: [],
  current: [],
  customized: [],
  declined: [],
  declinedIgnored: [],
  staleRootSeeds: [],
  excluded: 0,
  gitignoreMerged: false,
  removed: [],
});

// Stands in for the FETCHED source tree's modules, recording the options it was handed.
function fetchedInstaller(seen, captured) {
  return async (url) => {
    seen.push(url);
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
    return {
      install: (o) => {
        captured.push(o);
        return emptyReport();
      },
      pruneObsoleteTemplates: () => ({ pruned: [] }),
    };
  };
}

test("runUpdate: prefers the FETCHED installer over this project's installed one", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const seen = [];
  const captured = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: () => {},
    importFn: fetchedInstaller(seen, captured),
  });
  assert.equal(res.ok, true);
  assert.equal(captured.length, 1, "the fetched install() ran");
  assert.ok(
    seen.every((u) => u.includes("/SRC/")),
    `every import must resolve against the SOURCE, not the project: ${seen.join(", ")}`,
  );
  // The statically-imported local install() would have sidecar'd the customized CLAUDE.md.
  assert.ok(
    !("proj/CLAUDE.md.harness-new" in fsLike._f),
    "the project's own install() did NOT run",
  );
});

test("runUpdate: a throwing importFn degrades to the installed installer and still completes", async () => {
  // D2: the updater is the self-healing path — it must be able to RUN in order to deliver the
  // fix for whatever is broken. Mirrors the missing-env-sync guarantee above.
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(res.ok, true, "the update still completes");
  assert.equal(JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]).version, "1.49");
  assert.equal(
    fsLike._f["proj/CLAUDE.md.harness-new"],
    "v2-new",
    "the local installer did the work",
  );
  assert.ok(
    logs.some((l) => /take effect on the NEXT update/.test(l)),
    "and says so, rather than silently pairing an old installer with a new source",
  );
});

test("runUpdate: a fetched module missing an export falls back", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: async () => ({}),
  });
  assert.equal(res.ok, true);
  assert.ok(logs.some((l) => /missing an expected export/.test(l)));
  assert.equal(fsLike._f["proj/CLAUDE.md.harness-new"], "v2-new", "local installer did the work");
});

// An OLD fetched install() (deliberate downgrade / incident recovery) returns a report predating
// the declined / declinedIgnored / staleRootSeeds buckets. loadInstaller runs it as designed; the
// report-printing that follows must tolerate the missing buckets, not TypeError after the files are
// already installed and the version stamp written.
function oldShapeInstaller(captured) {
  return async (url) => {
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
    return {
      install: (o) => {
        captured.push(o);
        // Pre-Items-1/3 report: no declined / declinedIgnored / staleRootSeeds keys at all.
        return {
          copied: [],
          unchanged: [],
          skipped: [],
          refreshed: [],
          current: [],
          customized: [],
          excluded: 0,
          gitignoreMerged: false,
          removed: [],
        };
      },
      pruneObsoleteTemplates: () => ({ pruned: [] }),
    };
  };
}

test("runUpdate: an OLD fetched installer's report (no declined/staleRootSeeds buckets) does not crash", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const captured = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: () => {},
    importFn: oldShapeInstaller(captured),
  });
  assert.equal(captured.length, 1, "the fetched OLD install() ran");
  assert.equal(res.ok, true, "the update completes instead of throwing on the missing buckets");
  assert.equal(
    JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]).version,
    "1.49",
    "and the version stamp is written",
  );
});

// The settings.json hook merge lives in the FETCHED installer (install() + its renderer), so the
// merge and its report land on the very update that ships them — the project's own updater only
// feature-detects the renderer, never imports the module.
test("runUpdate: renders the fetched installer's settings.json hook-merge report and records it", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const lines = [];
  const settingsHooks = {
    status: "merged",
    written: true,
    kept: [],
    manual: null,
    changes: [{ op: "add", event: "PostToolUse", matcher: "Read", hook: "log-knowledge.mjs" }],
  };
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (l) => lines.push(l),
    importFn: async (url) => {
      if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
      return {
        install: () => ({ ...emptyReport(), customized: [".claude/settings.json"], settingsHooks }),
        pruneObsoleteTemplates: () => ({ pruned: [] }),
        renderSettingsHooksReport: (r, tag) => [`${tag} added ${r.changes[0].hook}`],
      };
    },
  });
  assert.equal(res.ok, true);
  assert.ok(lines.includes("[update] added log-knowledge.mjs"), lines.join(" | "));
  assert.deepEqual(
    JSON.parse(fsLike._f["proj/.playdreams/var/state/update-report.json"]).settingsHooks,
    settingsHooks,
  );
});

test("runUpdate: the import check covers everything, and after a step back only the older release's modules", async () => {
  const checked = async (from, gate = {}) => {
    const { fsLike, gitRunner } = fakeProject();
    fsLike._f[`proj/${template}`] = JSON.stringify({ templateVersion: from });
    fsLike._f["proj/.playdreams/harness-version.json"] = JSON.stringify({
      version: from,
      commit: "oldcommit",
      source: "SRC",
    });
    const calls = [];
    const installer = fetchedInstaller([], []);
    const res = await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      allowUnsigned: true, // a step back needs it
      log: () => {},
      importFn: async (url) =>
        url.includes("smoke-import.mjs")
          ? {
              smokeImport: (...args) => {
                calls.push(args);
                return { checked: 1, failures: [] };
              },
              smokeImportTargets: () => ["old.mjs", "left-over.mjs"],
              readManifest: () => ({}),
              isManagedModule: (p) => p === "old.mjs",
              ...gate,
            }
          : installer(url),
    });
    assert.equal(res.ok, true);
    return calls;
  };
  assert.deepEqual(await checked("1.40"), [["proj", undefined]], "an update: the gate decides");
  assert.deepEqual(await checked("1.200.0"), [["proj", { targets: ["old.mjs"] }]]);
  // A release from before the manifest rule has no such function: its own check runs.
  assert.deepEqual(await checked("1.200.0", { readManifest: undefined }), [["proj", undefined]]);
});

test("runUpdate: --adopt-all passes force into install(); --force does NOT", async () => {
  // force has always meant "bypass the cleanliness block + version check". Wiring it through to
  // install() would make the routine dirty-tree escape hatch silently destroy customizations.
  const adopt = [];
  await runUpdate({
    cwd: "proj",
    ...fakeProject(),
    sourceFlag: "SRC",
    log: () => {},
    adoptAll: true,
    importFn: fetchedInstaller([], adopt),
  });
  assert.equal(adopt[0].force, true, "--adopt-all overwrites the project's customizations");

  const forced = [];
  const res = await runUpdate({
    cwd: "proj",
    ...fakeProject({ dirty: true }),
    sourceFlag: "SRC",
    log: () => {},
    force: true,
    importFn: fetchedInstaller([], forced),
  });
  assert.equal(res.ok, true, "--force still gets past the dirty-tree block");
  assert.ok(!forced[0].force, "but never overwrites customizations");
});

test("runUpdate: appends new .env keys and records envKeysSeen", async () => {
  const { fsLike, gitRunner } = fakeProject();
  // a seeded project whose .env.example gained GEMINI_API_KEY since the baseline
  fsLike._f["proj/.env.example"] = "# OpenAI.\nOPENAI_API_KEY=\n# Gemini.\nGEMINI_API_KEY=\n";
  fsLike._f["proj/.env"] = "OPENAI_API_KEY=sk-SECRET\n";
  fsLike._f["proj/.playdreams/harness-version.json"] = JSON.stringify({
    version: "1.40",
    commit: "oldcommit",
    source: "SRC",
    envKeysSeen: ["OPENAI_API_KEY"],
  });

  const logs = [];
  const res = await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
  });
  assert.equal(res.ok, true);
  assert.match(fsLike._f["proj/.env"], /GEMINI_API_KEY=/, "new key appended to .env");
  assert.ok(fsLike._f["proj/.env"].includes("sk-SECRET"), "existing value untouched");
  const state = JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]);
  assert.ok(state.envKeysSeen.includes("GEMINI_API_KEY"), "baseline updated");
  assert.ok(
    logs.some((l) => /\[update\] added 1 new config key/.test(l)),
    "report line printed",
  );
});

// --- sidecar minimization (v1.108) ---

test("runUpdate: records previousVersion/previousCommit — the merge base for the resolver", async () => {
  const { fsLike, gitRunner } = fakeProject();
  await runUpdate({ cwd: "proj", fsLike, gitRunner, sourceFlag: "SRC", log: () => {} });
  const state = JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]);
  assert.equal(state.version, "1.49");
  assert.equal(state.previousVersion, "1.40");
  assert.equal(state.previousCommit, "oldcommit");
});

test("runUpdate: no version marker → the from-version comes from the project's OLD manifest", async () => {
  const { fsLike, gitRunner } = fakeProject();
  delete fsLike._f["proj/.playdreams/harness-version.json"];
  const MAN = "proj/.playdreams/template-manifest.json";
  fsLike._f[MAN] = JSON.stringify({ templateVersion: "1.150.0" });
  const incoming = JSON.parse(fsLike._f["SRC/" + template]);
  fsLike._f["SRC/" + template] = JSON.stringify({ ...incoming, templateVersion: "1.151.0" });
  signFakeSource(fsLike._f);
  const resolveArgs = [];
  const logs = [];
  await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    resolve: true,
    log: (m) => logs.push(m),
    importFn: async (url) => {
      if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
      if (url.includes("resolve-sidecars.mjs"))
        return {
          runResolveSidecars: (o) => {
            resolveArgs.push(o);
            return { appliedFiles: [], plan: { residue: [] } };
          },
        };
      return {
        install: () => {
          fsLike._f[MAN] = fsLike._f["SRC/" + template]; // install overwrites it
          return emptyReport();
        },
        pruneObsoleteTemplates: () => ({ pruned: [] }),
      };
    },
  });
  assert.ok(
    logs.some((l) => l.startsWith("[update] v1.150.0 -> v1.151.0")),
    "from-version printed, not v?",
  );
  const state = JSON.parse(fsLike._f["proj/.playdreams/harness-version.json"]);
  assert.equal(state.previousVersion, "1.150.0");
  assert.equal(state.previousCommit, null);
  assert.equal(resolveArgs[0]?.previousVersion, "1.150.0", "resolver gets the same base");
});

test("runUpdate: no marker still means NOT up to date (no commit known)", async () => {
  const { fsLike, gitRunner } = fakeProject();
  delete fsLike._f["proj/.playdreams/harness-version.json"];
  fsLike._f["proj/.playdreams/template-manifest.json"] = JSON.stringify({
    templateVersion: "1.49",
  });
  const res = await runUpdate({ cwd: "proj", fsLike, gitRunner, sourceFlag: "SRC", log: () => {} });
  assert.notEqual(res.upToDate, true);
});

// An installer whose report carries a stale root seed, so the wording gate can be exercised.
function staleRootInstaller(captured = []) {
  return async (url) => {
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
    return {
      install: (o) => {
        captured.push(o);
        return {
          ...emptyReport(),
          staleRootSeeds: ["autoloads/screenshot.gd"],
          wrongEngineSeeds: ["autoloads/screenshot.gd"],
        };
      },
      pruneObsoleteTemplates: () => ({ pruned: [] }),
    };
  };
}

test("runUpdate: the Godot-autoload wording is engine-gated and fails CLOSED", async () => {
  for (const engine of ["godot", "unity", "web", undefined, "gdot"]) {
    const { fsLike, gitRunner } = fakeProject();
    fsLike._f["proj/.playdreams/config.json"] = JSON.stringify({ engine, gameDir: "Game" });
    const logs = [];
    await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      log: (m) => logs.push(m),
      importFn: staleRootInstaller(),
    });
    const godotNote = logs.find((l) => l.includes("the engine cannot resolve it"));
    if (engine === "godot") assert.ok(godotNote, "godot: the autoload note is printed");
    else assert.equal(godotNote, undefined, `${engine}: no Godot-autoload claim`);
    // The wrong-engine bucket is reported for every engine — it is a plain leftover-file note.
    assert.ok(
      logs.some((l) => /belongs to another engine's lane/.test(l)),
      `${engine}: the wrong-engine leftover is reported`,
    );
  }
});

test("runUpdate: reports engine-foreign removals and kept files, and records both buckets", async () => {
  const { fsLike, gitRunner } = fakeProject();
  fsLike._f["proj/.playdreams/config.json"] = JSON.stringify({ engine: "web" });
  const logs = [];
  await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: async (url) => {
      if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
      return {
        install: () => ({
          ...emptyReport(),
          engineForeignSkipped: 3,
          engineForeignRemoved: [".playdreams/engines/godot/a.md", "autoloads/screenshot.gd"],
          engineForeignKept: [".playdreams/code-templates/mine.gd"],
        }),
        pruneObsoleteTemplates: () => ({ pruned: [] }),
      };
    },
  });
  assert.ok(logs.includes("[update] removed engine-foreign (stock): 2 file(s)"), logs.join("\n"));
  assert.ok(
    logs.includes("[update] kept engine-foreign (customized): .playdreams/code-templates/mine.gd"),
  );
  const rep = JSON.parse(fsLike._f["proj/.playdreams/var/state/update-report.json"]);
  assert.deepEqual(rep.engineForeignRemoved, [
    ".playdreams/engines/godot/a.md",
    "autoloads/screenshot.gd",
  ]);
  assert.deepEqual(rep.engineForeignKept, [".playdreams/code-templates/mine.gd"]);
});

test("runUpdate: an older installer without the engine-foreign buckets prints nothing about them", async () => {
  const { fsLike, gitRunner } = fakeProject();
  const logs = [];
  await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: (m) => logs.push(m),
    importFn: staleRootInstaller(),
  });
  assert.ok(!logs.some((l) => l.includes("engine-foreign")));
  const rep = JSON.parse(fsLike._f["proj/.playdreams/var/state/update-report.json"]);
  assert.deepEqual(rep.engineForeignRemoved, []);
  assert.deepEqual(rep.engineForeignKept, []);
});

test("runUpdate: code-templates are withheld from unity AND web, shipped when the engine is unknown", async () => {
  for (const [engine, expected] of [
    ["godot", true],
    ["unity", false],
    ["web", false],
    [undefined, true],
    ["typo", true],
  ]) {
    const { fsLike, gitRunner } = fakeProject();
    fsLike._f["proj/.playdreams/config.json"] = JSON.stringify({ engine });
    const captured = [];
    await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      log: () => {},
      importFn: staleRootInstaller(captured),
    });
    assert.equal(
      captured[0].includeCodeTemplates,
      expected,
      `engine=${engine} → includeCodeTemplates=${expected} (unknown fails OPEN)`,
    );
  }
});

test("runUpdate: the engine comes from scope-state when config.json does not declare one", async () => {
  const { fsLike, gitRunner } = fakeProject();
  fsLike._f["proj/.playdreams/config.json"] = JSON.stringify({});
  fsLike._f["proj/.playdreams/var/state/scope-state.json"] = JSON.stringify({
    engine: { engine: "web" },
  });
  const captured = [];
  await runUpdate({
    cwd: "proj",
    fsLike,
    gitRunner,
    sourceFlag: "SRC",
    log: () => {},
    importFn: staleRootInstaller(captured),
  });
  assert.equal(captured[0].includeCodeTemplates, false, "web resolved from the ledger");
});

// --- per-file adopt ---

function adoptFs(files) {
  const store = new Map(Object.entries(files));
  const norm = (p) => p.replaceAll("\\", "/");
  return {
    _f: store,
    existsSync: (p) => store.has(norm(p)),
    readFileSync: (p) => {
      if (!store.has(norm(p))) throw new Error("ENOENT");
      return store.get(norm(p));
    },
    writeFileSync: (p, d) => store.set(norm(p), d),
    rmSync: (p) => store.delete(norm(p)),
    mkdirSync: () => {},
    readdirSync: (d) =>
      [...store.keys()]
        .filter((k) => k.startsWith(`${norm(d)}/`))
        .map((k) => k.slice(norm(d).length + 1)),
  };
}

test("adoptSidecars: dry run leaves the file, sidecar and recorded base byte-identical", () => {
  const fsLike = adoptFs({
    "p/CLAUDE.md": "mine",
    "p/CLAUDE.md.harness-new": "new",
    "p/.playdreams/install-base/manifest.json": '{"files":{"CLAUDE.md":"original"}}',
  });
  const before = new Map(fsLike._f);
  const logs = [];
  const r = adoptSidecars({
    cwd: "p",
    fsLike,
    paths: ["CLAUDE.md"],
    dryRun: true,
    log: (m) => logs.push(m),
    gitRunner: () => "CLAUDE.md.harness-new\0",
  });
  assert.deepEqual(fsLike._f, before);
  assert.deepEqual(r.adopted, ["CLAUDE.md"]);
  assert.match(logs.join("\n"), /would adopt CLAUDE.md/);
  assert.match(logs.join("\n"), /would remove.*CLAUDE.md.harness-new/i);
  assert.doesNotMatch(logs.join("\n"), /adopted|is gone|will show/);
});

test("CLI --adopt --dry-run previews the action and count without writes", () => {
  const cwd = makeTempDir("adopt-preview-");
  const script = fileURLToPath(new URL("./update-harness.mjs", import.meta.url));
  writeFileSync(join(cwd, "CLAUDE.md"), "mine");
  writeFileSync(join(cwd, "CLAUDE.md.harness-new"), "new");
  const snapshot = () => readdirSync(cwd).map((p) => [p, readFileSync(join(cwd, p))]);
  const before = snapshot();
  const log = execFileSync(process.execPath, [script, "--adopt", "CLAUDE.md", "--dry-run"], {
    cwd,
    windowsHide: true,
    env: spawnEnvForTests(),
    encoding: "utf8",
  });
  assert.deepEqual(
    readdirSync(cwd),
    before.map(([p]) => p),
  );
  assert.deepEqual(snapshot(), before);
  assert.match(log, /would adopt CLAUDE.md/);
  assert.match(log, /would adopt 1 sidecar/);
});

test("a dry-run update CLI never stamps a telemetry row on exit", () => {
  const root = makeTempDir("update-preview-");
  const proc = new EventEmitter();
  proc.argv = ["node", join(root, ".playdreams/scripts/update-harness.mjs"), "--dry-run"];
  recordEntryScriptRun({ proc, root, env: { HARNESS_TELEMETRY: "on" } });
  proc.emit("exit", 0);
  assert.deepEqual(readdirSync(root), []);
});

test("runUpdate: a held lock names the path and the user's recovery option", async () => {
  const cwd = makeTempDir("update-busy-");
  mkdirSync(dirname(join(cwd, UPDATE_LOCK)), { recursive: true });
  writeFileSync(join(cwd, UPDATE_LOCK), JSON.stringify({ pid: process.ppid }));
  const logs = [];
  const res = await runUpdate({ cwd, log: (m) => logs.push(m) });
  assert.equal(res.locked, true);
  assert.ok(logs.join("\n").includes(UPDATE_LOCK));
  assert.match(logs.join("\n"), /you can delete/i);
});

test("adoptSidecars: the recorded base becomes the adopted bytes", () => {
  const fs = adoptFs({ "p/a.mjs": "mine", "p/a.mjs.harness-new": "new-a" });
  adoptSidecars({ cwd: "p", fsLike: fs, paths: ["a.mjs"], log: () => {}, gitRunner: () => "" });
  const rec = JSON.parse(fs._f.get("p/.playdreams/install-base/manifest.json"));
  assert.equal(rec.files["a.mjs"], hashContent("new-a"));
});

test("adoptSidecars: adopts exactly the named files and consumes their sidecars", () => {
  const fs = adoptFs({
    "p/a.mjs": "mine",
    "p/a.mjs.harness-new": "new-a",
    "p/b.mjs": "mine-b",
    "p/b.mjs.harness-new": "new-b",
  });
  const logs = [];
  const r = adoptSidecars({
    cwd: "p",
    fsLike: fs,
    paths: ["a.mjs", "missing.mjs"],
    log: (m) => logs.push(m),
  });
  assert.deepEqual(r.adopted, ["a.mjs"]);
  assert.deepEqual(r.missing, ["missing.mjs"]);
  assert.equal(fs._f.get("p/a.mjs"), "new-a");
  assert.equal(fs._f.has("p/a.mjs.harness-new"), false, "sidecar consumed");
  assert.equal(fs._f.get("p/b.mjs"), "mine-b", "untouched file stays");
  assert.equal(fs._f.has("p/b.mjs.harness-new"), true, "untouched sidecar stays");
});

test("adoptSidecars: a path given WITH the .harness-new suffix resolves to the same file", () => {
  const fs = adoptFs({ "p/a.mjs": "mine", "p/a.mjs.harness-new": "new-a" });
  const r = adoptSidecars({ cwd: "p", fsLike: fs, paths: ["a.mjs.harness-new"], log: () => {} });
  assert.deepEqual(r.adopted, ["a.mjs"]);
  assert.equal(fs._f.get("p/a.mjs"), "new-a");
});

test("formattingOnlyPaths reads the class the update report already ships", () => {
  const fs = adoptFs({
    "p/.playdreams/var/state/update-report.json": JSON.stringify({
      formattingOnly: [".playdreams/scripts/x.mjs"],
      customizedManaged: [".playdreams/scripts/x.mjs", ".playdreams/scripts/y.mjs"],
    }),
  });
  assert.deepEqual(formattingOnlyPaths({ cwd: "p", fsLike: fs }), [".playdreams/scripts/x.mjs"]);
  assert.deepEqual(formattingOnlyPaths({ cwd: "nope", fsLike: fs }), [], "absent report → []");
});

// Task 11: the fetched installer's skillOverlaps are logged; an old-shape report logs none.
function overlapInstaller(extra) {
  return async (url) => {
    if (url.includes("mcp-build.mjs")) return { buildMcpConfig: () => ({ mcpServers: {} }) };
    return {
      install: () => ({ ...emptyReport(), ...extra }),
      pruneObsoleteTemplates: () => ({ pruned: [] }),
    };
  };
}
test("runUpdate: logs one skill-overlap line per flagged local skill, none for an old-shape report", async () => {
  for (const [extra, want] of [
    [
      {
        skillOverlaps: [{ local: "local-a", harnessSkill: "a", reasons: ["description-overlap"] }],
      },
      1,
    ],
    [{}, 0],
  ]) {
    const { fsLike, gitRunner } = fakeProject();
    const lines = [];
    const res = await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner,
      sourceFlag: "SRC",
      log: (l) => lines.push(l),
      importFn: overlapInstaller(extra),
    });
    assert.equal(res.ok, true);
    const hits = lines.filter((l) => String(l).startsWith("[update] skill overlap: local-a"));
    assert.equal(hits.length, want, lines.join(" | "));
    assert.equal(lines.filter((l) => String(l).includes("skill overlap")).length, want);
  }
});

test("runUpdate: a tree dirty only with telemetry logs is not blocked; a foreign file still is", async () => {
  for (const [status, blocked] of [
    [" M .playdreams/var/tracking/x.jsonl", false],
    [" M .playdreams/var/tracking/x.jsonl\n M Game/main.gd", true],
    ["?? .claude/worktrees/\n?? .worktrees/", false],
    ["?? .worktrees/feat/a.txt\n M .claude/worktrees/x/b.mjs", false],
    ["?? .claude/worktrees/\n M Game/main.gd", true],
  ]) {
    const { fsLike, gitRunner } = fakeProject();
    const logs = [];
    const res = await runUpdate({
      cwd: "proj",
      fsLike,
      gitRunner: (args, cwd) => (args[0] === "status" ? status : gitRunner(args, cwd)),
      sourceFlag: "SRC",
      log: (m) => logs.push(m),
    });
    assert.equal(res.ok, !blocked, logs.join(" | "));
    assert.equal(
      logs.some((l) => /BLOCKED/.test(l)),
      blocked,
    );
  }
});
