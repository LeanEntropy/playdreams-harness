import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  acquireTarball,
  applyTemplate,
  cachePath,
  versionPinAdvisory,
  webPlacementDefault,
} from "./apply-template.mjs";
import { PD_ASSETS_ORIGIN, PD_TEMPLATES_ORIGIN } from "./lib/pd-origins.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// --- minimal ustar tar.gz builder (clean archives) ---
function tarHeader({ name, size = 0, type = "0" }) {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100, "ascii");
  h.write("0000000\0", 108, "ascii");
  h.write("0000000\0", 116, "ascii");
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
  h.write("00000000000\0", 136, "ascii");
  h.write("        ", 148, "ascii");
  h.write(type, 156, 1, "ascii");
  h.write("ustar\0", 257, "ascii");
  h.write("00", 263, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}
function makeTarGz(files) {
  const blocks = [];
  for (const [name, body] of Object.entries(files)) {
    const data = Buffer.from(body);
    blocks.push(tarHeader({ name, size: data.length }));
    const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
    data.copy(padded);
    blocks.push(padded);
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}
const sha = (u8) => createHash("sha256").update(u8).digest("hex");
const ab = (buf) => Uint8Array.from(buf).buffer;
const okFetch = (gz) => async () => ({ ok: true, arrayBuffer: async () => ab(gz) });
const mktmp = (p) => makeTempDir(p);

test("acquireTarball refuses a missing catalog sha256 before downloading", async (t) => {
  const doFetch = t.mock.fn(okFetch(Buffer.from("unchecked")));
  await assert.rejects(
    acquireTarball({
      id: "x",
      sha256: undefined,
      tarballUrl: `${PD_TEMPLATES_ORIGIN}/t/x.tar.gz`,
      doFetch,
    }),
    { code: "NO_SHA256", message: /--allow-unhashed/ },
  );
  assert.equal(doFetch.mock.callCount(), 0);
});

test("acquireTarball refuses a missing catalog sha256 even on a cache hit", async () => {
  const cacheDir = mktmp("acq-unhashed-");
  mkdirSync(join(cacheDir, "templates"));
  writeFileSync(cachePath(cacheDir, "x", undefined), "unchecked");
  await assert.rejects(acquireTarball({ id: "x", cacheDir }), { code: "NO_SHA256" });
});

test("acquireTarball requires an explicit boolean override for a missing hash", async () => {
  await assert.rejects(
    acquireTarball({ id: "x", sha256: "", allowUnhashed: "false" }),
    { code: "NO_SHA256" },
  );
});

test("acquireTarball sends the bearer only to the exact templates origin", async (t) => {
  const gz = makeTarGz({ "template.json": "{}" });
  for (const base of [
    "https://other.host",
    PD_ASSETS_ORIGIN,
    `${PD_TEMPLATES_ORIGIN}.example`,
    `${PD_TEMPLATES_ORIGIN}:8443`,
    `${PD_TEMPLATES_ORIGIN}:443`,
  ]) {
    const tarballUrl = `${base}/x.tar.gz`;
    const doFetch = t.mock.fn(okFetch(gz));
    await acquireTarball({ id: "x", sha256: sha(gz), tarballUrl, token: "k", doFetch });
    const [, opts] = doFetch.mock.calls[0].arguments;
    const trusted = new URL(base).origin === PD_TEMPLATES_ORIGIN;
    assert.equal(new Headers(opts.headers).get("authorization"), trusted ? "Bearer k" : null);
    assert.equal(opts.redirect, "error");
  }
});

test("acquireTarball refuses non-HTTPS URLs even with --allow-unhashed", async (t) => {
  const doFetch = t.mock.fn(okFetch(Buffer.from("unchecked")));
  for (const tarballUrl of ["http://other.host/x", "file:///x", "invalid"]) {
    await assert.rejects(
      acquireTarball({ id: "x", tarballUrl, allowUnhashed: true, doFetch }),
      /HTTPS/,
    );
  }
  assert.equal(doFetch.mock.callCount(), 0);
});

test("applyTemplate with --allow-unhashed warns and applies without disclosing the key", async (t) => {
  const destRoot = mktmp("apply-unhashed-");
  const gz = makeTarGz({ "template.json": "{}", "scripts/main.gd": "extends Node" });
  const doFetch = t.mock.fn(okFetch(gz));
  const warn = t.mock.method(console, "warn", () => {});
  const opts = {
    id: "x",
    destRoot,
    index: { templates: [{ id: "x", tarballUrl: "https://other.host/x.tar.gz" }] },
    url: PD_TEMPLATES_ORIGIN,
    token: "k",
    cacheDir: mktmp("unhashed-cache-"),
    doFetch,
    allowUnhashed: true,
  };
  await applyTemplate(opts);
  assert.equal(readFileSync(join(destRoot, "scripts/main.gd"), "utf8"), "extends Node");
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /WARNING.*--allow-unhashed.*sha256/i);
  assert.equal(new Headers(doFetch.mock.calls[0].arguments[1].headers).has("authorization"), false);
  await assert.rejects(applyTemplate({ ...opts, allowUnhashed: false }), { code: "NO_SHA256" });
  opts.index.templates[0].sha256 = "0".repeat(64);
  await assert.rejects(applyTemplate(opts), /sha256 mismatch/i);
});

test("acquireTarball downloads, verifies sha256, caches; second call serves cache without fetching", async () => {
  const gz = makeTarGz({ "a.gd": "x" });
  const cacheDir = mktmp("acq-cache-");
  let fetches = 0;
  const doFetch = async () => {
    fetches++;
    return { ok: true, arrayBuffer: async () => ab(gz) };
  };
  try {
    const b1 = await acquireTarball({
      id: "t",
      sha256: sha(gz),
      tarballUrl: "https://svc/templates/t.tar.gz",
      cacheDir,
      doFetch,
    });
    assert.equal(sha(b1), sha(gz));
    assert.ok(existsSync(cachePath(cacheDir, "t", sha(gz))));
    const b2 = await acquireTarball({
      id: "t",
      sha256: sha(gz),
      tarballUrl: "https://svc/templates/t.tar.gz",
      cacheDir,
      doFetch,
    });
    assert.equal(sha(b2), sha(gz));
    assert.equal(fetches, 1, "second call must hit cache, not the network");
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("acquireTarball rejects a sha256 mismatch", async () => {
  const gz = makeTarGz({ "a.gd": "x" });
  const cacheDir = mktmp("acq-bad-");
  try {
    await assert.rejects(
      () =>
        acquireTarball({
          id: "t",
          sha256: "0".repeat(64),
          tarballUrl: "https://svc/t.tar.gz",
          cacheDir,
          doFetch: okFetch(gz),
        }),
      /sha256 mismatch/i,
    );
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("acquireTarball gives an explicit offline error on a cold cache (id, sha, cache path, retry url)", async () => {
  const cacheDir = mktmp("acq-off-");
  try {
    await assert.rejects(
      () =>
        acquireTarball({
          id: "mahjong-solitaire",
          sha256: "abc123",
          tarballUrl: "https://svc/templates/mahjong-solitaire.tar.gz",
          cacheDir,
          doFetch: async () => {
            throw new Error("offline");
          },
        }),
      (err) => {
        assert.match(err.message, /mahjong-solitaire/);
        assert.match(err.message, /abc123/);
        assert.match(err.message, /https:\/\/svc\/templates\/mahjong-solitaire\.tar\.gz/);
        assert.match(err.message, /cache/i);
        return true;
      },
    );
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("applyTemplate (godot) downloads, extracts, and lands the whole tree into an empty project", async () => {
  const gz = makeTarGz({
    "scripts/main.gd": "extends Node",
    "project.godot": "[app]",
    "template.json": "{}",
  });
  const index = { templates: [{ id: "demo", engine: "godot", sha256: sha(gz) }] };
  const dest = mktmp("apply-godot-");
  const cacheDir = mktmp("apply-godot-cache-");
  try {
    const r = await applyTemplate({
      id: "demo",
      destRoot: dest,
      url: "https://svc",
      index,
      cacheDir,
      doFetch: okFetch(gz),
    });
    assert.equal(r.engine, "godot");
    assert.ok(r.copied.includes("scripts/main.gd"));
    assert.equal(readFileSync(join(dest, "scripts", "main.gd"), "utf8"), "extends Node");
  } finally {
    rmSync(dest, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("applyTemplate (unity) keeps an asset and its .meta together", async () => {
  const gz = makeTarGz({
    "Assets/Player.cs": "class P{}",
    "Assets/Player.cs.meta": "guid: 1",
    "template.json": "{}",
  });
  const index = { templates: [{ id: "u", engine: "unity", sha256: sha(gz) }] };
  const dest = mktmp("apply-unity-");
  const cacheDir = mktmp("apply-unity-cache-");
  try {
    const r = await applyTemplate({
      id: "u",
      destRoot: dest,
      url: "https://svc",
      index,
      cacheDir,
      doFetch: okFetch(gz),
    });
    assert.equal(r.engine, "unity");
    assert.ok(existsSync(join(dest, "Assets", "Player.cs")));
    assert.ok(existsSync(join(dest, "Assets", "Player.cs.meta")));
  } finally {
    rmSync(dest, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("applyTemplate rejects an unknown template id", async () => {
  const index = { templates: [{ id: "demo", engine: "godot", sha256: "x" }] };
  await assert.rejects(
    () =>
      applyTemplate({
        id: "nope",
        destRoot: mktmp("apply-x-"),
        url: "https://svc",
        index,
        doFetch: okFetch(makeTarGz({ a: "b" })),
      }),
    /unknown template/i,
  );
});

test("versionPinAdvisory: older template applies with deltas, newer warns loudly, match/missing silent (B4)", () => {
  // Verdict (scope #19): an older template on a newer project is the floor-only policy's normal
  // case — it applies; the text names the deltas instead of warning.
  assert.equal(
    versionPinAdvisory({
      id: "mahjong",
      templateEngineVersion: "4.6",
      projectEngineVersion: "4.7",
    }),
    'template "mahjong" built on 4.6, project on 4.7 — it applies; expect the deltas in coding-standards.md.',
  );
  // numeric, not string, compare: 4.10 is newer than 4.9
  assert.match(
    versionPinAdvisory({ id: "m", templateEngineVersion: "4.9", projectEngineVersion: "4.10" }),
    /built on 4\.9, project on 4\.10/,
  );
  const warn = versionPinAdvisory({
    id: "mahjong",
    templateEngineVersion: "4.8",
    projectEngineVersion: "4.7",
  });
  assert.match(warn, /pinned to engine 4\.8/);
  assert.match(warn, /\/upgrade-engine/);
  // patch-level differences within a major.minor do not warn
  assert.equal(
    versionPinAdvisory({ id: "m", templateEngineVersion: "4.6", projectEngineVersion: "4.6.2" }),
    null,
  );
  // old catalog entries carry no pin -> advisory off
  assert.equal(
    versionPinAdvisory({ id: "m", templateEngineVersion: undefined, projectEngineVersion: "4.7" }),
    null,
  );
  assert.equal(
    versionPinAdvisory({ id: "m", templateEngineVersion: "4.6", projectEngineVersion: null }),
    null,
  );
});

// /new-game is optional on the web track: a clone into an unrecorded web project records a folder
// named after the template instead of refusing. Other engines keep the refusal.
test("webPlacementDefault: an unrecorded web project gets <id>/; godot still refuses", () => {
  for (const [engine, settled] of [
    ["web", true],
    ["godot", false],
  ]) {
    const root = mktmp("apt-web-");
    try {
      mkdirSync(join(root, ".playdreams"), { recursive: true });
      const cfgPath = join(root, ".playdreams", "config.json");
      writeFileSync(cfgPath, JSON.stringify({ engine }));
      const r = webPlacementDefault(root, "space-golf");
      assert.equal(r.settled, settled, engine);
      const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
      if (engine === "web")
        assert.deepEqual([cfg.gameDir, cfg.gameDirMode], ["space-golf", "subdir"]);
      else assert.equal(cfg.gameDir, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
