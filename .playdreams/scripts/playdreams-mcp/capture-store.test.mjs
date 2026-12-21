// Phase 3 storage: studio screenshots land in .playdreams/var/screenshots/studio/, the Chrome
// profile of a full-page capture in .playdreams/var/tmp/studio-chrome/<id>/, both swept at host start.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { encodePng } from "../png-codec.mjs";
import {
  captureDirs,
  MAX_PNG_BYTES,
  pngProblem,
  SHOT_KINDS,
  sweepStudioCaptures,
  writeShot,
} from "./capture-store.mjs";

const png = (w = 2, h = 2) => encodePng({ width: w, height: h, data: new Uint8Array(w * h * 4) });
const rel = (root, p) => relative(root, p).replaceAll("\\", "/");

test("the capture dirs are the plan's cache paths, inside the project", () => {
  const root = makeTempDir("pd-cap-");
  const d = captureDirs(root);
  assert.equal(rel(root, d.shots), ".playdreams/var/screenshots/studio");
  assert.equal(rel(root, d.chrome), ".playdreams/var/tmp/studio-chrome");
});

test("writeShot validates the PNG and writes one file under screenshots/studio", () => {
  const root = makeTempDir("pd-cap-");
  const out = writeShot(root, "viewport", png(3, 2));
  assert.equal(out.width, 3);
  assert.equal(out.height, 2);
  assert.match(
    rel(root, out.pngPath),
    /^\.playdreams\/var\/screenshots\/studio\/viewport-[\w-]+\.png$/,
  );
  assert.ok(existsSync(out.pngPath));
  assert.throws(() => writeShot(root, "viewport", Buffer.from("not a png")), { code: "BAD_PNG" });
  assert.throws(() => writeShot(root, "../x", png()), { code: "BAD_KIND" });
  assert.ok(SHOT_KINDS.includes("overlay"));
});

test("pngProblem refuses a bad signature, an oversize body and absurd dimensions", () => {
  assert.equal(pngProblem(png()), null);
  assert.match(pngProblem(Buffer.alloc(30)), /signature/);
  assert.match(pngProblem(Buffer.alloc(MAX_PNG_BYTES + 1)), /larger/);
  const huge = Buffer.from(png());
  huge.writeUInt32BE(100000, 16);
  assert.match(pngProblem(huge), /dimensions/);
});

test("the host-start sweep drops day-old shots and every leftover Chrome profile", () => {
  const root = makeTempDir("pd-cap-");
  const d = captureDirs(root);
  const fresh = writeShot(root, "stage", png()).pngPath;
  const old = writeShot(root, "stage", png()).pngPath;
  const past = new Date(Date.now() - 25 * 3600 * 1000);
  utimesSync(old, past, past);
  mkdirSync(join(d.chrome, "p-left"), { recursive: true });
  writeFileSync(join(d.chrome, "p-left", "Local State"), "{}");
  const r = sweepStudioCaptures(root);
  assert.deepEqual(r, { shots: 1, profiles: 1 });
  assert.ok(existsSync(fresh));
  assert.ok(!existsSync(old));
  assert.deepEqual(readdirSync(d.chrome), []);
  assert.deepEqual(sweepStudioCaptures(makeTempDir("pd-cap-empty-")), { shots: 0, profiles: 0 });
});
