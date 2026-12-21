import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectBinDisagreement,
  parseGodotVersion,
  resolveActiveBin,
  resolveEngineVersionCached,
  versionFromBin,
} from "./engine-version.mjs";

test("parseGodotVersion: no-patch stable (4.7)", () => {
  assert.deepEqual(parseGodotVersion("4.7.stable.official.72d0a5c69"), {
    majorMinor: "4.7",
    patch: null,
    status: "stable",
    full: "4.7.stable",
  });
});
test("parseGodotVersion: patched stable (4.6.2)", () => {
  assert.deepEqual(parseGodotVersion("4.6.2.stable.official.6e5c8b5b7"), {
    majorMinor: "4.6",
    patch: "2",
    status: "stable",
    full: "4.6.2.stable",
  });
});
test("parseGodotVersion: rc from a filename hint", () => {
  const p = parseGodotVersion("Godot_v4.7-rc1_win64.exe");
  assert.equal(p?.majorMinor, "4.7");
  assert.equal(p?.status, "rc1");
});
test("parseGodotVersion: junk → null", () =>
  assert.equal(parseGodotVersion("not-a-version"), null));

test("resolveActiveBin prefers GODOT_BIN then GODOT_EDITOR_PATH", () => {
  assert.equal(resolveActiveBin({ GODOT_BIN: "/a", GODOT_EDITOR_PATH: "/b" }), "/a");
  assert.equal(resolveActiveBin({ GODOT_EDITOR_PATH: "/b" }), "/b");
  assert.equal(resolveActiveBin({}), null);
});

test("versionFromBin: --version wins; falls back to filename when --version fails", () => {
  const fsLike = { existsSync: () => true };
  const okExec = () => "4.7.stable.official.abc\n";
  assert.equal(
    versionFromBin("/x/Godot_v4.6.2-stable.exe", { execFn: okExec, fsLike }).majorMinor,
    "4.7",
  );
  const badExec = () => {
    throw new Error("spawn fail");
  };
  assert.equal(
    versionFromBin("/x/Godot_v4.6.2-stable.exe", { execFn: badExec, fsLike }).majorMinor,
    "4.6",
  );
});
test("versionFromBin: missing binary → null", () => {
  assert.equal(
    versionFromBin("/nope", { execFn: () => "4.7.stable", fsLike: { existsSync: () => false } }),
    null,
  );
});

test("detectBinDisagreement: OS var differs from .env value → disagree", () => {
  const fsLike = { existsSync: () => true, readFileSync: () => "GODOT_BIN=/env/4.7.exe\n" };
  const r = detectBinDisagreement({ root: "/p", baseEnv: { GODOT_BIN: "/os/4.6.exe" }, fsLike });
  assert.deepEqual(r, { osBin: "/os/4.6.exe", envBin: "/env/4.7.exe", disagree: true });
});
test("detectBinDisagreement: OS var absent → no disagreement", () => {
  const fsLike = { existsSync: () => true, readFileSync: () => "GODOT_BIN=/env/4.7.exe\n" };
  assert.equal(detectBinDisagreement({ root: "/p", baseEnv: {}, fsLike }).disagree, false);
});

test("resolveEngineVersionCached: execs once, then serves the mtime-keyed cache", () => {
  const bin = "/fake/godot.exe";
  const store = new Map(); // fake fs file store
  let execCount = 0;
  const fsLike = {
    existsSync: (p) =>
      String(p).replaceAll("\\", "/") === bin || store.has(String(p).replaceAll("\\", "/")),
    statSync: (p) => {
      if (String(p).replaceAll("\\", "/") !== bin) throw new Error("ENOENT");
      return { mtimeMs: 111 };
    },
    readFileSync: (p) => {
      const k = String(p).replaceAll("\\", "/");
      if (!store.has(k)) throw new Error("ENOENT");
      return store.get(k);
    },
    writeFileSync: (p, c) => store.set(String(p).replaceAll("\\", "/"), c),
    mkdirSync: () => {},
  };
  const execFn = () => {
    execCount++;
    return "4.6.2.stable.official.abc123\n";
  };
  const opts = { root: "/proj", baseEnv: { GODOT_BIN: bin }, execFn, fsLike };

  const v1 = resolveEngineVersionCached(opts);
  assert.equal(v1.majorMinor, "4.6");
  assert.equal(execCount, 1, "first resolve execs godot --version");

  const v2 = resolveEngineVersionCached(opts);
  assert.equal(v2.majorMinor, "4.6");
  assert.equal(execCount, 1, "second resolve is served from the cache (no exec)");

  // a swapped binary (different mtime) invalidates the cache
  fsLike.statSync = (p) => {
    if (String(p).replaceAll("\\", "/") !== bin) throw new Error("ENOENT");
    return { mtimeMs: 222 };
  };
  const v3 = resolveEngineVersionCached(opts);
  assert.equal(v3.majorMinor, "4.6");
  assert.equal(execCount, 2, "mtime change re-execs and re-caches");
});

test("resolveEngineVersionCached: missing binary resolves null without caching", () => {
  const fsLike = {
    existsSync: () => false,
    statSync: () => {
      throw new Error("ENOENT");
    },
    readFileSync: () => {
      throw new Error("ENOENT");
    },
    writeFileSync: () => {
      throw new Error("should not cache a miss");
    },
    mkdirSync: () => {},
  };
  assert.equal(
    resolveEngineVersionCached({
      root: "/proj",
      baseEnv: { GODOT_BIN: "/gone.exe" },
      execFn: () => "4.6.stable",
      fsLike,
    }),
    null,
  );
});

test("detectBinDisagreement reads the resolved FILE value (no raw parser); .env.local counts too", () => {
  const files = { "/p/.env": "", "/p/.env.local": "GODOT_BIN=/local/4.7.exe\n" };
  const fsLike = {
    readFileSync: (p) => {
      // The resolver resolves "/p" to an absolute path: "C:\p\.env" on Windows.
      const k = String(p)
        .replaceAll("\\", "/")
        .replace(/^[A-Za-z]:/, "");
      if (!(k in files)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return files[k];
    },
  };
  const r = detectBinDisagreement({ root: "/p", baseEnv: { GODOT_BIN: "/os/4.6.exe" }, fsLike });
  assert.deepEqual(r, { osBin: "/os/4.6.exe", envBin: "/local/4.7.exe", disagree: true });
});
