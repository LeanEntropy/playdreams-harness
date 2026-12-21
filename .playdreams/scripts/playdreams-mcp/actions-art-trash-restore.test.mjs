// X0 (plan 2026-11-20 §10): art_trash_restore puts a trash entry back, byte for byte, into the
// caller's own checkout (workdir, required like every write) and nowhere else.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deleteAsset, listTrash, planDelete } from "../art-delete.mjs";
import { project, SKETCH, shaAt } from "../lib/art-delete-testkit.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";

const call = (deps, args) =>
  invoke("art_trash_restore", args, { via: "mcp" }, { deps }).catch((e) => ({
    ok: false,
    code: e.code,
  }));

test("a restore brings back identical bytes into the workdir", async () => {
  const p = project("x0-restore-");
  const { trashId } = deleteAsset(p.root, p.target, planDelete(p.target, p.sketch));
  assert.equal(existsSync(join(p.root, SKETCH)), false);
  const r = await call({ studio: { repoRoot: p.root } }, { trash_id: trashId, workdir: p.root });
  assert.equal(r.ok, true, r.code);
  assert.equal(shaAt(p.root, SKETCH), p.sketch.sha256);
  const left = listTrash(p.root).entries.find((e) => e.trashId === trashId);
  assert.notEqual(left?.state, "done", "the entry is no longer a restorable delete");
});

test("the tool requires workdir, and a different file in the way is never overwritten", async () => {
  const p = project("x0-restore-");
  const { trashId } = deleteAsset(p.root, p.target, planDelete(p.target, p.sketch));
  const deps = { studio: { repoRoot: p.root } };
  writeFileSync(join(p.root, SKETCH), "someone else's sketch");
  assert.equal((await call(deps, { trash_id: trashId, workdir: p.root })).code, "WOULD_OVERWRITE");
  const tool = toolsFor({ forward: async () => null }).find((t) => t.name === "art_trash_restore");
  assert.deepEqual(tool.inputSchema.required, ["trash_id", "workdir"]);
});
