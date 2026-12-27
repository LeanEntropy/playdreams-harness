import { test } from "node:test";
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { crc32 } from "node:zlib";
import { register } from "../plugin.mjs";
import { archive, files } from "../pack.mjs";
import manifest from "../plugin.json" with { type: "json" };

const read = file => readFileSync(new URL("../" + file, import.meta.url));

test("only authenticated reads via the host", async () => {
  let handler;
  assert.throws(() => register({}), TypeError);
  register({
    paths:{ characters:import.meta.dirname + "/missing" },
    auth: { checkRequest: req => ({ ok:req.allowed }) },
    routes: { get(name, fn) { if (name === "library") handler = fn; } },
  });
  assert.throws(() => handler({}), /Access denied/);
  assert.deepEqual(await handler({ allowed:true }), { ok:true, characters:[] });
  const q = s => new URLSearchParams(s);
  assert.deepEqual(await handler({ allowed:true }, q("approved=true")), { ok:false, status:400,
    code:"UNKNOWN_FILTER", error:"unknown filter 'approved' — use designSignedOff" });
  assert.equal((await handler({ allowed:true }, q("bogus=1"))).error, "unknown filter 'bogus'");
  assert.deepEqual(await handler({ allowed:true }, q("designSignedOff=true")), { ok:true, characters:[] });
});

test("manifest and executable files match trust pins", () => {
  for (const [file, sha] of Object.entries(manifest.sha256))
    assert.equal(hash("sha256", read(file)), sha);
  for (const asset of manifest.assets) {
    assert(manifest.sha256["client/"+asset]);
    assert(files.includes("client/"+asset));
  }
});

// The page cannot load a module that is missing from one of these lists, and nothing else notices.
test("every client file, test and browser check on disk is in the lists that ship it", () => {
  const disk = folder => readdirSync(new URL("../" + folder, import.meta.url), { withFileTypes:true })
    .filter(f => f.isFile()).map(f => f.name).sort();
  const client = disk("client");
  assert.deepEqual([...manifest.assets].sort(), client);
  assert.deepEqual(client.filter(f => !manifest.sha256["client/" + f]), []);
  for (const folder of ["client","tests","harness-patch"])
    assert.deepEqual(disk(folder).filter(f => !files.includes(folder + "/" + f)), [], folder);
});

test("ZIP directory points to the exact release files", () => {
  const zip = archive();
  assert.deepEqual(zip, archive());
  const seen = new Set();
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  let pos = zip.readUInt32LE(end + 16);
  while (pos < end) {
    assert.equal(zip.readUInt32LE(pos), 0x02014b50);
    const local = zip.readUInt32LE(pos + 42);
    const len = zip.readUInt16LE(pos + 28);
    const name = zip.toString("utf8", pos + 46, pos + 46 + len);
    assert.match(name, /^characters\/[\w./-]+$/);
    assert.doesNotMatch(name, /\.\.|\.env|key|node_modules|cache|\/art\/|prototypes|\/\.playdreams(?:\/|$)/i);
    assert.equal(zip.toString("utf8",local+30,local+30+len), name);
    const start = local + 30 + len;
    const data = zip.subarray(start, start + zip.readUInt32LE(pos + 24));
    assert.equal(crc32(data), zip.readUInt32LE(pos + 16));
    const file = name.slice(11);
    if (/\.glb/i.test(file)) assert(["fixtures/lantern.glb","fixtures/fox/revs/r0-legacy/model.glb"].includes(file));
    assert.deepEqual(data, read(file));
    seen.add(file);
    pos += 46 + len;
  }
  assert.equal(pos, end);
  assert.deepEqual(seen, new Set(files));
  for (const path of Object.keys(manifest.sha256)) assert(seen.has(path),path);
  for (const required of ["fixtures/lantern.glb","fixtures/fox/revs/r0-legacy/model.glb","plugin.json","plugin.mjs","harness-patch/startup.mjs","tests/index.test.mjs","INTEGRATION.md"])
    assert(seen.has(required));
});
