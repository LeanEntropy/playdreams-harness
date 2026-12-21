// The three import surfaces (plan 2026-11-18 §9.4, §12, Task 11): POST gallery/import (target =
// the tab's X-PD-Edit-Target only), the art_import_version MCP tool (target = workdir) and
// `art-studio.mjs import` (target = the cwd's checkout). All reach importVersion.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { main as artStudio } from "./art-studio.mjs";
import { call } from "./lib/art-gallery-testkit.mjs";
import { importScene, pid, sha } from "./lib/art-import-testkit.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";

const HDR = "x-pd-edit-target";

async function scene() {
  const s = await importScene("art-import-surf-");
  const ctx = { ...s.ctxFor(s.home), writeRootOpts: { runGit: s.runGit } };
  const body = {
    pathId: pid("art/new.png"),
    sha256: sha(s.b.N),
    rev: s.revIn("w1", "art/new.png", s.b.N),
  };
  return { s, ctx, body };
}

test("POST gallery/import: no edit target is 409; with one it imports into that checkout", async () => {
  const { s, ctx, body } = await scene();
  const none = await call(ctx, "POST", "gallery/import", {}, body);
  assert.equal(none.status, 409);
  assert.equal(none.json.code, "EDIT_TARGET_REQUIRED");
  assert.equal(existsSync(join(s.home, "art/new.png")), false);
  const w2 = s.target("w2").checkoutId;
  const ok = await call(ctx, "POST", "gallery/import", { [HDR]: w2 }, body);
  assert.equal(ok.status, 200, ok.body);
  assert.deepEqual(ok.json.copied, ["art/new.png", "art/new.json"]);
  assert.deepEqual(readFileSync(join(s.root("w2"), "art/new.png")), s.b.N);
  assert.equal(existsSync(join(s.home, "art/new.png")), false, "only the header's checkout");
  const bad = await call(ctx, "POST", "gallery/import", { [HDR]: w2 }, { ...body, path: "x" });
  assert.equal(bad.status, 400);
  const unknown = await call(ctx, "POST", "gallery/import", { [HDR]: "w-000000000000" }, body);
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.code, "WORKDIR_UNKNOWN");
});

test("POST gallery/import: differing content lists the files; confirmOverwrite imports", async () => {
  const { s, ctx } = await scene();
  const body = {
    pathId: pid("art/hero.png"),
    sha256: sha(s.b.H2),
    rev: s.revIn("w1", "art/hero.png", s.b.H2),
  };
  const main = { [HDR]: "w-main" };
  const r = await call(ctx, "POST", "gallery/import", main, body);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, "OVERWRITE_NEEDS_CONFIRM");
  assert.deepEqual(r.json.files, ["art/hero.png"]);
  assert.deepEqual(readFileSync(join(s.home, "art/hero.png")), s.b.H1);
  const ok = await call(ctx, "POST", "gallery/import", main, { ...body, confirmOverwrite: true });
  assert.equal(ok.status, 200, ok.body);
  assert.deepEqual(readFileSync(join(s.home, "art/hero.png")), s.b.H2);
  const stale = await call(ctx, "POST", "gallery/import", main, { ...body, rev: "f".repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "CHANGED");
  assert.equal(stale.json.changed, true);
});

test("art_import_version needs workdir and imports into it; art-studio import uses the cwd", async () => {
  const { s, body } = await scene();
  const deps = { studio: { repoRoot: s.home }, writeRootOpts: { runGit: s.runGit } };
  const args = { pathId: body.pathId, sha256: body.sha256, rev: body.rev };
  await assert.rejects(
    invoke("art_import_version", args, { via: "mcp" }, { deps }),
    (e) => e.code === "WORKDIR_REQUIRED",
  );
  await assert.rejects(
    invoke("art_import_version", args, { via: "ui" }, { deps }),
    (e) => e.code === "NO_BUTTON",
  );
  const r = await invoke(
    "art_import_version",
    { ...args, workdir: s.root("w2") },
    { via: "mcp" },
    { deps },
  );
  assert.deepEqual(r.untrusted.copied, ["art/new.png", "art/new.json"]);
  assert.equal(r.target, "Working copy");
  assert.ok(existsSync(join(s.root("w2"), "art/new.png")));
  const out = [];
  const err = [];
  const code = artStudio(
    ["import", "--path", "art/new.png", "--sha256", body.sha256, "--rev", body.rev],
    {
      cwd: s.home,
      home: s.home,
      runGit: s.runGit,
      env: { PD_ART_ACTOR: "agent:jen" },
      stdout: (x) => out.push(x),
      stderr: (x) => err.push(x),
    },
  );
  assert.equal(code, 0, err.join(""));
  assert.deepEqual(JSON.parse(out.join("")).copied, ["art/new.png", "art/new.json"]);
  assert.match(err.join(""), /imported into: Main project/);
  assert.deepEqual(readFileSync(join(s.home, "art/new.json")), s.b.NJ);
});
