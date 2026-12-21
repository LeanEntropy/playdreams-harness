// Chat parity for stars: art_star stars / unstars, art_list { starred: true } is the Starred group,
// art_show says starred, studio_filter takes category "starred", and the trash round trip keeps it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteAsset, planDelete, restoreTrash } from "../art-delete.mjs";
import { project } from "../lib/art-delete-testkit.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";

const run = (name, args, deps) =>
  invoke(name, args, { via: "mcp" }, { deps }).catch((e) => ({ ok: false, code: e.code }));
const starredPaths = async (deps) =>
  (await run("art_list", { starred: true }, deps)).untrusted.items.map((i) => i.path).sort();

test("art_star stars and unstars; art_list starred and art_show follow", async () => {
  const p = project("star-mcp-");
  const deps = { studio: { repoRoot: p.root } };
  const on = await run("art_star", { artId: p.hero.artId, starred: true }, deps);
  assert.deepEqual(
    { ok: on.ok, starred: on.starred, count: on.count },
    { ok: true, starred: true, count: 1 },
  );
  assert.deepEqual(await starredPaths(deps), [p.hero.rel]);
  const shown = await run("art_show", { artId: p.hero.artId }, deps);
  assert.equal(shown.starred, true);
  assert.equal((await run("art_show", { artId: p.sketch.artId }, deps)).starred, false);
  await run("art_star", { artId: p.hero.artId, starred: false }, deps);
  assert.deepEqual(await starredPaths(deps), []);
  assert.equal((await run("art_star", { artId: "a-nope", starred: true }, deps)).code, "NOT_FOUND");
});

test("a trashed image leaves Starred; restoring it brings it back starred", async () => {
  const p = project("star-trash-");
  const deps = { studio: { repoRoot: p.root } };
  await run("art_star", { artId: p.sketch.artId, starred: true }, deps);
  const { trashId } = deleteAsset(p.root, p.target, planDelete(p.target, p.sketch));
  assert.deepEqual(await starredPaths(deps), []);
  restoreTrash(p.root, trashId, null);
  assert.deepEqual(await starredPaths(deps), [p.sketch.rel]);
});

test("the tools expose the star: art_star's schema, art_list's flag, studio_filter's category", () => {
  const tools = toolsFor({ forward: async () => null });
  const by = (n) => tools.find((t) => t.name === n);
  assert.deepEqual(by("art_star").inputSchema.required, ["artId", "starred"]);
  assert.equal(by("art_list").inputSchema.properties.starred.type, "boolean");
  assert.ok(by("studio_filter").inputSchema.properties.category.enum.includes("starred"));
});

test("a chat star is pushed to open studio pages at once (live event art)", async () => {
  const p = project("star-push-");
  const sent = [];
  const deps = { studio: { repoRoot: p.root }, hub: { broadcast: (e, d) => sent.push([e, d]) } };
  const r = await run("art_star", { artId: p.hero.artId, starred: true }, deps);
  assert.deepEqual(sent, [
    ["art", { kind: "star", artId: p.hero.artId, starred: true, rev: r.rev, count: 1 }],
  ]);
});
