import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { artDirectionSwatches } from "./characters-swatches.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

function repoWith(t, palette) {
  const root = makeTempDir("swatches-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (palette !== undefined) {
    mkdirSync(join(root, ".playdreams", "var", "jen"), { recursive: true });
    writeFileSync(
      join(root, ".playdreams", "var", "jen", "art-direction.json"),
      typeof palette === "string" ? palette : JSON.stringify({ palette }),
    );
  }
  return root;
}

test("a flat palette keeps document order, skips non-colour values and lowercases", (t) => {
  const root = repoWith(t, { sea: "#2F6FB0", alpha: 0.4, sand: "#f6f3eb", note: "warm" });
  assert.deepEqual(artDirectionSwatches(root), [
    { name: "sea", hex: "#2f6fb0" },
    { name: "sand", hex: "#f6f3eb" },
  ]);
});

test("a grouped palette reads {hex, role} entries and joins nested key paths with /", (t) => {
  const root = repoWith(t, {
    primary: { hex: "#c8332a", role: "accent" },
    ui: { text: { hex: "#3a2415", role: "body" }, link: "#c2632b" },
  });
  assert.deepEqual(artDirectionSwatches(root), [
    { name: "primary", hex: "#c8332a" },
    { name: "ui/text", hex: "#3a2415" },
    { name: "ui/link", hex: "#c2632b" },
  ]);
});

test("#rgb expands, alpha drops and duplicates keep the first name", (t) => {
  const root = repoWith(t, {
    short: "#abc",
    glass: "#11223380",
    tint: { hex: "#1234" },
    again: "#aabbcc",
    copy: { hex: "#112233" },
  });
  assert.deepEqual(artDirectionSwatches(root), [
    { name: "short", hex: "#aabbcc" },
    { name: "glass", hex: "#112233" },
  ]);
});

test("the list caps at 24 swatches", (t) => {
  const palette = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`c${i}`, `#0000${i.toString(16).padStart(2, "0")}`]),
  );
  const swatches = artDirectionSwatches(repoWith(t, palette));
  assert.equal(swatches.length, 24);
  assert.deepEqual(swatches[23], { name: "c23", hex: "#000017" });
});

test("a missing or unreadable art direction gives no swatches", (t) => {
  assert.deepEqual(artDirectionSwatches(repoWith(t)), []);
  assert.deepEqual(artDirectionSwatches(repoWith(t, "{not json")), []);
  assert.deepEqual(artDirectionSwatches(repoWith(t, JSON.stringify({ palette: "red" }))), []);
});
