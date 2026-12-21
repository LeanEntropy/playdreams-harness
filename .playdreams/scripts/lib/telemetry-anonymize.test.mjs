import assert from "node:assert/strict";
import { test } from "node:test";
import { anonymize, stripPaths } from "./telemetry-anonymize.mjs";

test("model ids survive unchanged — FLUX.2 and FLUX.3 stay distinguishable", () => {
  const a = anonymize({
    provider: "runcomfy",
    model: "blackforestlabs/flux-3/image-edit",
    note: "used flux-2/dev/text-to-image then blackforestlabs/flux-3/image-edit",
  });
  assert.equal(a.model, "blackforestlabs/flux-3/image-edit");
  assert.equal(a.note, "used flux-2/dev/text-to-image then blackforestlabs/flux-3/image-edit");
  assert.equal(anonymize({ model: "flux-2/dev/text-to-image" }).model, "flux-2/dev/text-to-image");
});

test("model/provider are exempt even when they look like a path", () => {
  assert.equal(
    anonymize({ model: "C:\\models\\x.safetensors" }).model,
    "C:\\models\\x.safetensors",
  );
});

test("absolute and relative paths still reduce to a basename", () => {
  assert.equal(stripPaths("C:\\Users\\x\\proj\\a.png"), "a.png");
  assert.equal(stripPaths("C:/Users/x/proj/a.png"), "a.png");
  assert.equal(stripPaths("/home/x/proj/a.png"), "a.png");
  assert.equal(stripPaths("./art/tiles/a.png"), "a.png");
  assert.equal(stripPaths("failed at C:\\Users\\x\\a.png: timeout"), "failed at a.png: timeout");
  assert.equal(stripPaths("art\\tiles\\a.png"), "a.png", "a backslash marks a path");
  assert.equal(
    anonymize({ payloadRef: "C:/projects/studio/game/art/tile.png" }).payloadRef,
    "tile.png",
  );
});

test("URLs are not mangled as paths (credential scrubbing is the outbound guard's job)", () => {
  assert.equal(stripPaths("https://runcomfy.net/a/b"), "https://runcomfy.net/a/b");
});

test("free-text keys drop; structure kept", () => {
  const a = anonymize({
    kind: "mcp",
    ctx: { engine: "godot" },
    comment: "x",
    notes: "y",
    file: "C:/a/b.tscn",
  });
  assert.deepEqual(a, { kind: "mcp", ctx: { engine: "godot" }, file: "b.tscn" });
});
