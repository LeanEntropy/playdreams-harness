// Character publish containment (Sol review 2026-12-20 S4): every install path is fenced to the
// configured game directory, not the checkout. A root outside the game dir, or reached through a
// linked directory, is refused; a refusal mid-install removes the files this publish wrote.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { test } from "node:test";
import { planPublish, publishTint } from "../studio-plugins/characters/plugin.mjs";
import { publishFixture } from "../studio-plugins/characters/tests/publish-fixture.mjs";
import * as roots from "./characters-export-roots.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const APPROVAL = `apr_${"0".repeat(24)}`;

// A directory link: a junction on Windows (no admin needed), a symlink elsewhere.
const link = (target, path) =>
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");

function withFixture(fn) {
  return async (t) => {
    const f = await publishFixture(t);
    try {
      await fn(f);
    } finally {
      f.ctx.localJobs.close();
    }
  };
}

test("the host fence keeps paths inside the game dir and refuses links on the way", () => {
  assert.equal(typeof roots.gameFence, "function", "the host exports the game-dir fence");
  const base = makeTempDir("char-fence-");
  const game = join(base, "game");
  const outside = join(base, "outside");
  mkdirSync(game);
  mkdirSync(outside);
  link(outside, join(game, "linked"));
  const contain = roots.gameFence(game);
  assert.equal(contain(join(game, "characters")), true, "a new dir under the game dir");
  assert.equal(contain(game), true);
  assert.equal(contain(outside), false);
  assert.equal(contain(join(game, "..", "outside")), false);
  assert.equal(contain(join(game, "linked")), false);
  assert.equal(contain(join(game, "linked", "characters")), false);
});

test("the config's game dir, not the checkout, is the fence", () => {
  const repo = makeTempDir("char-gameroot-");
  mkdirSync(join(repo, ".playdreams"));
  writeFileSync(
    join(repo, ".playdreams", "config.json"),
    JSON.stringify({ engine: "godot", gameDir: "Game", gameDirMode: "subdir" }),
  );
  assert.equal(roots.characterGameRoot(repo), join(repo, "Game"));
});

test(
  "an export root outside the game dir is refused at plan time",
  withFixture(async (f) => {
    const game = join(f.root, "game");
    mkdirSync(game);
    f.ctx.contain = roots.gameFence(game);
    assert.throws(() => planPublish(f.ctx, undefined, f.input), /Character publish unavailable/);
    delete f.ctx.contain;
    assert.throws(
      () => planPublish(f.ctx, undefined, f.input),
      /Character publish unavailable/,
      "no host fence: refused, never unfenced",
    );
  }),
);

test(
  "an export root reached through a linked dir inside the game dir is refused",
  withFixture(async (f) => {
    const game = join(f.root, "game");
    mkdirSync(game);
    link(f.ctx.paths.exportRoots["web-three"], join(game, "linked"));
    f.ctx.contain = roots.gameFence(game);
    f.ctx.paths.exportRoots["web-three"] = join(game, "linked");
    assert.throws(() => planPublish(f.ctx, undefined, f.input), /Character publish unavailable/);
  }),
);

test(
  "a refusal mid-install removes the files this publish wrote",
  withFixture(async (f) => {
    const exportDir = f.ctx.paths.exportRoots["web-three"];
    const fixtureFile = (p) =>
      readFileSync(new URL(`../studio-plugins/characters/fixtures/${p}`, import.meta.url));
    const rev = `sha256:${createHash("sha256").update(fixtureFile("lantern.json")).digest("hex")}`;
    const license = { id: "CC0-1.0", source: "blender/lantern.py", author: "PlayDreams" };
    f.ctx.publishExtras = () => ({
      items: [{ id: "lantern", rev, glb: fixtureFile("lantern.glb"), license }],
    });
    // The model installs first; the item's folder is refused after it.
    f.ctx.contain = (p) => !p.split(sep).includes("items");
    const plan = planPublish(f.ctx, undefined, f.input);
    const err = await publishTint(f.ctx, plan, APPROVAL).catch((e) => e);
    assert.ok(err instanceof Error, "the publish is refused");
    assert.deepEqual(err.cleanup?.left, [], "nothing it wrote is left behind");
    assert.ok(err.cleanup?.removed.length >= 1, "the installed model was removed");
    assert.deepEqual(readdirSync(exportDir), [], "no new files under the export root");
  }),
);

test(
  "rollback removes only the bytes it wrote: a file replaced since install survives in left",
  withFixture(async (f) => {
    const exportDir = f.ctx.paths.exportRoots["web-three"];
    const fixtureFile = (p) =>
      readFileSync(new URL(`../studio-plugins/characters/fixtures/${p}`, import.meta.url));
    const rev = `sha256:${createHash("sha256").update(fixtureFile("lantern.json")).digest("hex")}`;
    const license = { id: "CC0-1.0", source: "blender/lantern.py", author: "PlayDreams" };
    const clip = Buffer.from(`${JSON.stringify({ name: "blink", dur: 1 })}\n`);
    f.ctx.publishExtras = () => ({
      items: [{ id: "lantern", rev, glb: fixtureFile("lantern.glb"), license }],
      faceClips: [{ name: "blink", dur: 1, bytes: clip }],
    });
    // The model and the item install; the face clip is refused. Before that refusal another
    // writer replaces the installed model with its own bytes at the same path.
    const allowed = (p) => !basename(p).startsWith("face.");
    let model;
    const other = Buffer.from("another writer's model");
    f.ctx.contain = (p) => {
      if (allowed(p)) return true;
      model = join(
        exportDir,
        "hero",
        readdirSync(join(exportDir, "hero")).find((n) => n.endsWith(".glb")),
      );
      unlinkSync(model);
      writeFileSync(model, other);
      return false;
    };
    const plan = planPublish(f.ctx, undefined, f.input);
    const err = await publishTint(f.ctx, plan, APPROVAL).catch((e) => e);
    assert.ok(err instanceof Error && model, "the publish is refused after the model installed");
    assert.ok(existsSync(model), "the other writer's file survives the rollback");
    assert.deepEqual(readFileSync(model), other, "with its own bytes");
    assert.deepEqual(err.cleanup?.left, [model, dirname(model)], "it and its folder are reported");
    const item = err.cleanup?.removed.find((p) => p.endsWith(".glb"));
    assert.ok(item?.includes(`${sep}items${sep}`), "the untouched item GLB was removed");
    assert.equal(existsSync(item), false);
    assert.equal(existsSync(join(exportDir, "items")), false, "its empty folder too");
  }),
);
