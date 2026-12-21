import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadIndex } from "./art-registry.mjs";
import { main } from "./art-studio.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

const png = (fill = 7) => encodePng({ width: 2, height: 2, data: Buffer.alloc(16, fill) });

function repo(files = {}) {
  const root = makeTempDir("art-cli-");
  const all = {
    ".playdreams/config.json": JSON.stringify({ gameDir: "Game", gameDirMode: "subdir" }),
    ...files,
  };
  for (const [rel, data] of Object.entries(all)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), data);
  }
  return root;
}

function run(root, argv, env = {}) {
  let out = "";
  let err = "";
  const code = main(argv, {
    cwd: root,
    env,
    stdout: (s) => {
      out += s;
    },
    stderr: (s) => {
      err += s;
    },
  });
  return { code, out, err };
}

test("register writes one created record and prints its artId", () => {
  const root = repo({ "art/logo.png": png(1) });
  const r = run(root, [
    "register",
    "--file",
    "art/logo.png",
    "--origin",
    "hand-authored",
    "--label",
    "logo",
  ]);
  assert.equal(r.code, 0, r.err);
  const id = r.out.trim();
  const rec = loadIndex(root).records.get(id);
  assert.ok(rec, `no record for "${id}"`);
  assert.equal(rec.origin, "hand-authored");
  assert.equal(rec.generator.tool, "art-studio-register");
  assert.equal(rec.label, "logo");
  assert.equal(loadIndex(root).records.size, 1);
});

test("register --set with 3 files writes one set record", () => {
  const root = repo({ "art/s/1.png": png(1), "art/s/2.png": png(2), "art/s/3.png": png(3) });
  const argv = ["register", "--set", "--origin", "generated", "--model", "veo-4"];
  for (const f of ["art/s/1.png", "art/s/2.png", "art/s/3.png"]) argv.push("--file", f);
  const r = run(root, argv);
  assert.equal(r.code, 0, r.err);
  const recs = [...loadIndex(root).records.values()];
  assert.equal(recs.length, 1);
  assert.equal(recs[0].file.kind, "set");
  assert.equal(recs[0].file.members.length, 3);
  assert.equal(recs[0].generator.model, "veo-4");
});

test("verify exits 1 listing an unregistered file, 0 after register", () => {
  const root = repo({ "art/a.png": png(1) });
  const bad = run(root, ["verify"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /art\/a\.png/);
  assert.equal(run(root, ["register", "--file", "art/a.png", "--origin", "hand-authored"]).code, 0);
  const ok = run(root, ["verify"]);
  assert.equal(ok.code, 0, ok.out);
});

test("verify over nothing is UNVERIFIABLE (exit 2), never a pass; a clean tree prints a PASS census", () => {
  const empty = run(repo(), ["verify"]);
  assert.equal(empty.code, 2, empty.err);
  assert.match(empty.err, /\[art-studio\] \[\?\] UNVERIFIABLE/);
  const root = repo({ "art/a.png": png(1) });
  run(root, ["register", "--file", "art/a.png", "--origin", "hand-authored"]);
  const ok = run(root, ["verify"]);
  assert.equal(ok.code, 0);
  assert.match(ok.out, /PASS: 1 of 1 media file\(s\)/);
});

test("verify exits 1 when a registered file's sha differs", () => {
  const root = repo({ "art/a.png": png(1) });
  run(root, ["register", "--file", "art/a.png", "--origin", "hand-authored"]);
  writeFileSync(join(root, "art/a.png"), png(9));
  const r = run(root, ["verify"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /art\/a\.png/);
});

test("show by path finds the newest record", () => {
  const root = repo({ "art/a.png": png(1) });
  run(root, ["register", "--file", "art/a.png", "--origin", "hand-authored", "--label", "one"]);
  writeFileSync(join(root, "art/a.png"), png(2));
  const second = run(root, [
    "register",
    "--file",
    "art/a.png",
    "--origin",
    "hand-authored",
    "--label",
    "two",
  ]).out.trim();
  const r = run(root, ["show", "art/a.png"]);
  assert.equal(r.code, 0, r.err);
  const rec = JSON.parse(r.out);
  assert.equal(rec.artId, second);
  assert.equal(rec.label, "two");
});

test("whoami prints the env actor", () => {
  const root = repo();
  const r = run(root, ["whoami"], { PD_ART_ACTOR: "agent:jen" });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), {
    type: "agent",
    name: "jen",
    via: "cli",
    sessionId: null,
  });
});

test("list --json filters by location and kind", () => {
  const root = repo({ "art/a.png": png(1), "Game/b.png": png(2) });
  run(root, ["scan", "--full"]);
  const r = run(root, ["list", "--json", "--location", "build"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    JSON.parse(r.out).map((x) => x.file.path),
    ["Game/b.png"],
  );
});
