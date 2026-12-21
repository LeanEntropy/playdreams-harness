import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { extractTarGz, parseTar, validateEntryPath } from "./safe-extract.mjs";

// --- test-only tar writer (ustar). Lets us craft both clean and MALICIOUS archives. ---
function tarHeader({ name, size = 0, type = "0", linkname = "" }) {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, "utf8");
  h.write("0000644\0", 100, "ascii"); // mode
  h.write("0000000\0", 108, "ascii"); // uid
  h.write("0000000\0", 116, "ascii"); // gid
  h.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii"); // size
  h.write("00000000000\0", 136, "ascii"); // mtime
  h.write("        ", 148, "ascii"); // checksum placeholder = 8 spaces
  h.write(type, 156, 1, "ascii"); // typeflag
  h.write(linkname, 157, 100, "utf8");
  h.write("ustar\0", 257, "ascii"); // magic
  h.write("00", 263, "ascii"); // version
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return h;
}
function makeTar(entries) {
  const blocks = [];
  for (const e of entries) {
    const data = e.type === "5" ? Buffer.alloc(0) : Buffer.from(e.data ?? "");
    blocks.push(tarHeader({ ...e, size: data.length }));
    if (data.length) {
      const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
      data.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024, 0)); // end-of-archive
  return Buffer.concat(blocks);
}
const makeTarGz = (entries) => gzipSync(makeTar(entries));
const mkroot = () => makeTempDir("safe-extract-");

test("validateEntryPath accepts a normal nested path and normalizes ./", () => {
  assert.equal(validateEntryPath("scripts/main.gd").rel, "scripts/main.gd");
  assert.equal(validateEntryPath("./scenes/Main.tscn").rel, "scenes/Main.tscn");
});

test("validateEntryPath rejects traversal, absolute, drive, and backslash paths", () => {
  for (const bad of [
    "../escape.gd",
    "a/../../b",
    "/etc/passwd",
    "C:\\windows\\x",
    "scripts\\main.gd",
    "",
  ]) {
    assert.equal(validateEntryPath(bad).ok, false, `should reject: ${JSON.stringify(bad)}`);
  }
});

test("parseTar reads file entries with names, sizes, and data", () => {
  const entries = parseTar(
    makeTar([
      { name: "scripts/main.gd", data: "extends Node\n" },
      { name: "project.godot", data: "[application]\n" },
    ]),
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0].name, "scripts/main.gd");
  assert.equal(entries[0].type, "file");
  assert.equal(entries[0].data.toString(), "extends Node\n");
  assert.equal(entries[1].name, "project.godot");
});

test("parseTar classifies dir and symlink typeflags", () => {
  const entries = parseTar(
    makeTar([
      { name: "assets/", type: "5" },
      { name: "evil-link", type: "2", linkname: "/etc/passwd" },
    ]),
  );
  assert.equal(entries[0].type, "dir");
  assert.equal(entries[1].type, "symlink");
});

test("extractTarGz extracts a clean archive under the destination root", () => {
  const root = mkroot();
  try {
    const files = extractTarGz(
      makeTarGz([
        { name: "scripts/main.gd", data: "extends Node\n" },
        { name: "project.godot", data: "[application]\n" },
      ]),
      root,
    );
    assert.deepEqual(files.sort(), ["project.godot", "scripts/main.gd"]);
    assert.equal(readFileSync(join(root, "scripts", "main.gd"), "utf8"), "extends Node\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractTarGz refuses a traversal entry and writes NOTHING (no partial extraction)", () => {
  const root = mkroot();
  try {
    assert.throws(
      () =>
        extractTarGz(
          makeTarGz([
            { name: "ok.gd", data: "x" },
            { name: "../evil.gd", data: "pwned" },
          ]),
          root,
        ),
      /traversal|unsafe/i,
    );
    assert.equal(
      existsSync(join(root, "ok.gd")),
      false,
      "clean sibling must not be written when archive is hostile",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractTarGz rejects symlink, hardlink, and absolute entries", () => {
  const root = mkroot();
  try {
    assert.throws(
      () => extractTarGz(makeTarGz([{ name: "l", type: "2", linkname: "/etc/passwd" }]), root),
      /symlink|unsafe/i,
    );
    assert.throws(
      () => extractTarGz(makeTarGz([{ name: "h", type: "1", linkname: "x" }]), root),
      /hardlink|unsafe/i,
    );
    assert.throws(
      () => extractTarGz(makeTarGz([{ name: "/abs", data: "x" }]), root),
      /absolute|unsafe/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractTarGz enforces entry-count and total-size limits", () => {
  const root = mkroot();
  try {
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: "x" }));
    assert.throws(() => extractTarGz(makeTarGz(many), root, { maxEntries: 3 }), /too many|limit/i);
    assert.throws(
      () =>
        extractTarGz(makeTarGz([{ name: "big.txt", data: "x".repeat(2000) }]), root, {
          maxTotalBytes: 1000,
        }),
      /too large|limit/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractTarGz rejects duplicate paths", () => {
  const root = mkroot();
  try {
    assert.throws(
      () =>
        extractTarGz(
          makeTarGz([
            { name: "dup.gd", data: "a" },
            { name: "dup.gd", data: "b" },
          ]),
          root,
        ),
      /duplicate/i,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
