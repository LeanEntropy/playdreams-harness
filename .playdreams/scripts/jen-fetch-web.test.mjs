import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import {
  classifyDownload,
  fetchAndImport,
  isPermissiveLicense,
  parseArgs,
  parseManifest,
  renderCredits,
  safeOutPath,
  validateUrl,
} from "./jen-fetch-web.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

// A minimal Response-like stub. status defaults to 200 (no redirect).
function fakeRes({ status = 200, location = null, bytes = Buffer.from(""), ok = true }) {
  return {
    ok,
    status,
    headers: {
      get: (k) => (String(k).toLowerCase() === "location" ? location : String(bytes.length)),
    },
    arrayBuffer: async () => bytes,
  };
}

test("validateUrl: accepts https public hosts", () => {
  assert.equal(
    validateUrl("https://upload.wikimedia.org/wikipedia/commons/x.svg"),
    "https://upload.wikimedia.org/wikipedia/commons/x.svg",
  );
});

test("validateUrl: rejects non-https and private/loopback/link-local hosts (SSRF guard)", () => {
  for (const bad of [
    "http://example.com/a.png",
    "file:///etc/passwd",
    "https://localhost/a.png",
    "https://127.0.0.1/a.png",
    "https://10.0.0.1/a.png",
    "https://192.168.1.5/a.png",
    "https://172.16.0.1/a.png",
    "https://169.254.0.1/a.png",
  ]) {
    assert.throws(() => validateUrl(bad), undefined, `should reject ${bad}`);
  }
});

test("classifyDownload: raster magic bytes, svg text, html unknown", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  const html = Buffer.from("<!doctype html><html><body>404</body></html>");
  assert.deepEqual(classifyDownload(png), { kind: "raster", format: "png" });
  assert.deepEqual(classifyDownload(svg), { kind: "svg", format: "svg" });
  assert.deepEqual(classifyDownload(html), { kind: "unknown", format: null });
});

test("isPermissiveLicense: CC0/PD/CC-BY pass; share-alike and copyleft fail", () => {
  for (const ok of ["CC0", "cc-0", "CC0 1.0", "public domain", "PD", "CC BY", "CC-BY 4.0"]) {
    assert.equal(isPermissiveLicense(ok), true, ok);
  }
  for (const no of ["CC-BY-SA 4.0", "GPL", "All rights reserved", ""]) {
    assert.equal(isPermissiveLicense(no), false, no);
  }
});

test("parseManifest: normalizes and validates", () => {
  const m = parseManifest({
    sourcePage: "https://commons.wikimedia.org/x",
    license: "CC0",
    files: [{ url: "https://a/b.svg", out: "art/tiles/b.svg", label: "Bamboo 1" }],
  });
  assert.equal(m.license, "CC0");
  assert.equal(m.files.length, 1);
  assert.equal(m.files[0].out, "art/tiles/b.svg");
  assert.throws(() => parseManifest({ files: [] }), /non-empty/);
  assert.throws(() => parseManifest({ files: [{ url: "https://a/b.svg" }] }), /needs both/);
});

test("parseArgs: requires manifest or url+out, rejects both/unknown", () => {
  assert.ok(parseArgs(["--manifest", "m.json"]).manifest === "m.json");
  assert.ok(parseArgs(["--url", "https://a/b.svg", "--out", "art/b.svg"]).out === "art/b.svg");
  assert.ok(parseArgs(["--url", "https://a/b.svg"]).error);
  assert.ok(parseArgs(["--manifest", "m.json", "--url", "https://a/b.svg", "--out", "o"]).error);
  assert.ok(parseArgs(["--bogus"]).error);
});

test("renderCredits: groups by license, links source", () => {
  const md = renderCredits([
    {
      file: "art/tiles/b.svg",
      url: "u",
      sourcePage: "https://src",
      license: "CC0",
      attribution: "",
    },
    {
      file: "art/x.png",
      url: "u2",
      sourcePage: "https://src2",
      license: "CC-BY 4.0",
      attribution: "Jane Doe",
    },
  ]);
  assert.match(md, /## CC0/);
  assert.match(md, /## CC-BY 4\.0/);
  assert.match(md, /Jane Doe/);
  assert.match(md, /\(\[source\]\(https:\/\/src\)\)/);
});

test("fetchAndImport: downloads, validates, writes, emits provenance entry (injected deps)", async () => {
  const written = {};
  const imported = [];
  const svgBytes = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  const deps = {
    fetch: async () => fakeRes({ bytes: svgBytes }),
    writeFile: (p, b) => {
      written[p] = b;
    },
    writeImport: (p) => {
      imported.push(p);
      return p + ".import";
    },
  };
  const r = await fetchAndImport(
    {
      url: "https://upload.wikimedia.org/x/MJt1-.svg",
      out: "art/tiles/bamboo_1.svg",
      label: "Bamboo 1",
    },
    { sourcePage: "https://commons.wikimedia.org/cat", license: "CC0", attribution: "" },
    deps,
  );
  assert.equal(r.ok, true);
  assert.equal(r.finalPath, "art/tiles/bamboo_1.svg");
  assert.equal(r.importPath, "art/tiles/bamboo_1.svg.import");
  assert.ok(written["art/tiles/bamboo_1.svg"]);
  assert.deepEqual(imported, ["art/tiles/bamboo_1.svg"]);
  assert.equal(r.entry.license, "CC0");
  assert.equal(r.entry.sourcePage, "https://commons.wikimedia.org/cat");
});

test("fetchAndImport: rejects an HTML error page", async () => {
  const deps = {
    fetch: async () => fakeRes({ bytes: Buffer.from("<!doctype html><html>nope</html>") }),
    writeFile: () => assert.fail("should not write a non-image"),
    writeImport: () => assert.fail("should not import a non-image"),
  };
  await assert.rejects(
    fetchAndImport({ url: "https://x/login.html", out: "art/x.png" }, {}, deps),
    /Not an image/,
  );
});

test("safeOutPath: accepts art/ paths, rejects absolute + traversal", () => {
  assert.equal(safeOutPath("art/tiles/b.svg"), "art/tiles/b.svg");
  assert.equal(safeOutPath("art\\tiles\\b.svg"), "art/tiles/b.svg");
  for (const bad of [
    "../../etc/passwd",
    "art/../../secret",
    "/etc/passwd",
    "C:/Windows/x",
    "docs/x.png",
  ]) {
    assert.throws(() => safeOutPath(bad), undefined, `should reject ${bad}`);
  }
});

test("parseManifest: rejects out paths that escape art/", () => {
  assert.throws(
    () => parseManifest({ files: [{ url: "https://a/b.svg", out: "../../evil.sh" }] }),
    /path traversal|under art/,
  );
});

test("fetchAndImport: validates EACH redirect hop (SSRF guard)", async () => {
  const svgBytes = Buffer.from('<?xml version="1.0"?><svg/>');
  // 302 -> a loopback host: the hop must be rejected before any second fetch.
  const evil = {
    fetch: async (u) =>
      u.includes("upload")
        ? fakeRes({ bytes: svgBytes }) // never reached
        : fakeRes({ status: 302, location: "https://127.0.0.1/internal.svg" }),
    writeFile: () => assert.fail("should not write after a blocked redirect"),
    writeImport: () => assert.fail("should not import after a blocked redirect"),
  };
  await assert.rejects(
    fetchAndImport(
      { url: "https://commons.wikimedia.org/wiki/Special:FilePath/x.svg", out: "art/x.svg" },
      {},
      evil,
    ),
    /private\/loopback/,
  );

  // 302 -> a public host: followed and imported.
  const calls = [];
  const good = {
    fetch: async (u) => {
      calls.push(u);
      return u.includes("upload.wikimedia.org")
        ? fakeRes({ bytes: svgBytes })
        : fakeRes({ status: 302, location: "https://upload.wikimedia.org/x.svg" });
    },
    writeFile: () => {},
    writeImport: (p) => p + ".import",
  };
  const r = await fetchAndImport(
    { url: "https://commons.wikimedia.org/wiki/Special:FilePath/x.svg", out: "art/x.svg" },
    { license: "CC0" },
    good,
  );
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2); // original + one followed hop
});

test("fetchAndImport: registers an imported record with source url and license", async () => {
  const root = makeTempDir("pd-fetch-reg-");
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  const deps = {
    root,
    fetch: async () => fakeRes({ bytes: svg }),
    writeFile: (p, b) => {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), b);
    },
    writeImport: (p) => `${p}.import`,
  };
  const url = "https://upload.wikimedia.org/x/tile.svg";
  const ctx = { license: "CC-BY 4.0", attribution: "Jane Doe" };
  await fetchAndImport({ url, out: "art/tiles/tile.svg", label: "Tile" }, ctx, deps);
  const recs = [...loadIndex(root).records.values()];
  assert.equal(recs.length, 1);
  assert.equal(recs[0].origin, "imported");
  assert.equal(recs[0].file.path, "art/tiles/tile.svg");
  assert.equal(recs[0].generator.tool, "jen-fetch-web");
  assert.equal(recs[0].generator.op, "import");
  assert.equal(recs[0].source.url, url);
  assert.equal(recs[0].source.license, "CC-BY 4.0");
  assert.equal(recs[0].source.attribution, "Jane Doe");
});

// A20: the default writer created `art/tiles/` under the test's cwd (the repo) even though the
// test injects its own writeFile. An injected writer owns the write, directories included.
test("fetchAndImport: an injected writeFile owns the write — no directory is created", async () => {
  const out = `art/jen-fetch-web-probe-${process.pid}/b.svg`;
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>');
  const deps = {
    fetch: async () => fakeRes({ bytes: svg }),
    writeFile: () => {},
    writeImport: (p) => p,
  };
  await fetchAndImport({ url: "https://upload.wikimedia.org/x/b.svg", out }, {}, deps);
  assert.equal(existsSync(dirname(out)), false, `${dirname(out)} was created under the cwd`);
});
