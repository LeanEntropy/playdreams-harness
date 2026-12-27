// The .zip a player gets: every byte comes back, the same folder gives the same file, damage is noticed.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { listAabEntries } from "../audit-package-io.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { listTree, unzipTo, zipFolder } from "./zip-file.mjs";
import { zip as testZip } from "./zip-testkit.mjs";

function folder() {
  const dir = makeTempDir("pd-zip-");
  mkdirSync(join(dir, "data", "deep"), { recursive: true });
  writeFileSync(join(dir, "Spiel ä.exe"), Buffer.alloc(3_000_000, "abc"));
  writeFileSync(join(dir, "empty.txt"), "");
  writeFileSync(join(dir, "data", "deep", "x.dll"), "x");
  return dir;
}

test("pack and unpack: names, folders, an empty file and a large one survive", async () => {
  const dir = folder();
  const out = makeTempDir("pd-zip-out-");
  const zip = join(out, "a.zip");
  const { files } = await zipFolder(dir, zip);
  assert.deepEqual(files, ["Spiel ä.exe", "data/deep/x.dll", "empty.txt"]);
  assert.deepEqual(listAabEntries(zip), files, "another reader in the harness agrees");
  const back = join(out, "back");
  await unzipTo(zip, back);
  assert.deepEqual(listTree(back), files);
  for (const f of files)
    assert.ok(readFileSync(join(back, f)).equals(readFileSync(join(dir, f))), f);
});

test("the same content gives the same bytes", async () => {
  const out = makeTempDir("pd-zip-same-");
  await zipFolder(folder(), join(out, "a.zip"));
  await zipFolder(folder(), join(out, "b.zip"));
  assert.ok(readFileSync(join(out, "a.zip")).equals(readFileSync(join(out, "b.zip"))));
});

test("folders listed in the .zip are made; a file packed another way is refused", async () => {
  const back = makeTempDir("pd-zip-dirs-");
  const files = [
    { name: "a/", body: "" },
    { name: "a/b.txt", body: "b" },
  ];
  await unzipTo(testZip(files), back);
  assert.deepEqual(listTree(back), ["a/b.txt"]);
  await assert.rejects(unzipTo(testZip([{ name: "c", body: "c", store: true }]), back), /packed/);
});

test("a damaged, cut or escaping .zip is refused", async () => {
  const out = makeTempDir("pd-zip-bad-");
  const zip = join(out, "a.zip");
  await zipFolder(folder(), zip);
  const good = readFileSync(zip);
  const refuse = async (bytes, re) => {
    writeFileSync(zip, bytes);
    await assert.rejects(unzipTo(zip, join(out, "back")), re);
  };
  const flipped = Buffer.from(good);
  flipped.writeUInt32LE(1, good.readUInt32LE(good.length - 6) + 16); // the first file's checksum
  await refuse(flipped, /damaged/);
  await refuse(good.subarray(0, good.length - 30), /cut short/);
  await refuse(
    Buffer.from(good.toString("latin1").replaceAll("data/deep/", "../../../x"), "latin1"),
    /outside/,
  );
  await assert.rejects(zipFolder(makeTempDir("pd-zip-none-"), zip), /nothing to pack/);
});
