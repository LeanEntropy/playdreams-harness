// .playdreams/scripts/prototype-biome-vcs.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { disableBiomeVcsWithoutGit } from "./prototype-biome-vcs.mjs";
import { cmdNew, protoDir, templateDirFor } from "./prototype-registry.mjs";

const BIOME = `${JSON.stringify(
  {
    vcs: { enabled: true, clientKind: "git", useIgnoreFile: true },
    files: { ignoreUnknown: true },
  },
  null,
  2,
)}\n`;

function seedTemplate(root) {
  const dir = templateDirFor("phaser", root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "seed" }, null, 2));
  writeFileSync(join(dir, "biome.json"), BIOME);
  return dir;
}

function scaffold({ git }) {
  const root = makeTempDir("proto-biome-vcs-");
  if (git) mkdirSync(join(root, ".git"));
  const tpl = seedTemplate(root);
  cmdNew(root, { id: "first-light" }, () => new Date("2026-10-17T00:00:00Z"));
  return { root, tpl, biome: join(protoDir(root), "first-light", "biome.json") };
}

test("cmdNew without .git: scaffolded biome.json gets vcs.enabled false, template untouched", () => {
  const { tpl, biome } = scaffold({ git: false });
  const cfg = JSON.parse(readFileSync(biome, "utf8"));
  assert.equal(cfg.vcs.enabled, false);
  assert.equal(cfg.vcs.useIgnoreFile, true, "other vcs keys preserved");
  assert.deepEqual(cfg.files, { ignoreUnknown: true });
  assert.equal(readFileSync(join(tpl, "biome.json"), "utf8"), BIOME);
});

test("cmdNew with .git: scaffolded biome.json is byte-identical to the template", () => {
  const { biome } = scaffold({ git: true });
  assert.equal(readFileSync(biome, "utf8"), BIOME);
});

test("missing biome.json: no throw, nothing created", () => {
  const root = makeTempDir("proto-biome-vcs-");
  const dest = join(root, "p");
  mkdirSync(dest);
  assert.equal(disableBiomeVcsWithoutGit(root, dest), false);
  assert.equal(existsSync(join(dest, "biome.json")), false);
});

test("malformed biome.json: no throw, file untouched", () => {
  const root = makeTempDir("proto-biome-vcs-");
  const dest = join(root, "p");
  mkdirSync(dest);
  const bad = "{ vcs: not json,\n";
  writeFileSync(join(dest, "biome.json"), bad);
  assert.equal(disableBiomeVcsWithoutGit(root, dest), false);
  assert.equal(readFileSync(join(dest, "biome.json"), "utf8"), bad);
});

test("biome.json without a vcs block or already disabled: left alone", () => {
  const root = makeTempDir("proto-biome-vcs-");
  const dest = join(root, "p");
  mkdirSync(dest);
  for (const body of ['{\n  "files": {}\n}\n', '{\n  "vcs": { "enabled": false }\n}\n']) {
    writeFileSync(join(dest, "biome.json"), body);
    assert.equal(disableBiomeVcsWithoutGit(root, dest), false);
    assert.equal(readFileSync(join(dest, "biome.json"), "utf8"), body);
  }
});

function oneFile(body) {
  const root = makeTempDir("proto-biome-vcs-");
  const dest = join(root, "p");
  mkdirSync(dest);
  writeFileSync(join(dest, "biome.json"), body);
  return { root, dest, file: join(dest, "biome.json") };
}

test("the shipped template layout is preserved byte for byte apart from the one value", () => {
  const body = `{
  "$schema": "https://biomejs.dev/schemas/2.5.2/schema.json",
  "vcs": { "enabled": true, "clientKind": "git", "useIgnoreFile": true },
  "formatter": { "enabled": true, "indentWidth": 2 }
}
`;
  const { root, dest, file } = oneFile(body);
  assert.equal(disableBiomeVcsWithoutGit(root, dest), true);
  assert.equal(
    readFileSync(file, "utf8"),
    body.replace('"vcs": { "enabled": true', '"vcs": { "enabled": false'),
  );
});

test("a commented JSONC config with trailing commas is edited in place", () => {
  const body = `// project lint config
{
  /* "vcs": { "enabled": true } -- in a comment, not the real one */
  "linter": { "enabled": true }, // stays on
  "vcs": {
    // git integration
    "clientKind": "git",
    "enabled"  :  true, // flipped by the scaffold
    "useIgnoreFile": true,
  },
}
`;
  const { root, dest, file } = oneFile(body);
  assert.equal(disableBiomeVcsWithoutGit(root, dest), true);
  assert.equal(
    readFileSync(file, "utf8"),
    body.replace('"enabled"  :  true, // flipped', '"enabled"  :  false, // flipped'),
  );
});

test("a nested or string 'enabled' outside the top-level vcs block is never touched", () => {
  const body = '{ "linter": { "vcs": { "enabled": true } }, "files": { "x": "\\"vcs\\"" } }\n';
  const { root, dest, file } = oneFile(body);
  assert.equal(disableBiomeVcsWithoutGit(root, dest), false);
  assert.equal(readFileSync(file, "utf8"), body);
});
