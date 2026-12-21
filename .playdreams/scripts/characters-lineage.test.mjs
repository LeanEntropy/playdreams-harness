import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { foldEvents, readEvents } from "./art-registry.mjs";
import { JEN_LINK_ACTOR } from "./characters-jobs.mjs";
import { lineageStamp, stampedAppend } from "./characters-lineage.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";

const SHA = "c".repeat(64);
function repo(t, artDirection) {
  const root = makeTempDir("char-lineage-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (artDirection !== undefined) {
    mkdirSync(join(root, ".playdreams", "var", "jen"), { recursive: true });
    writeFileSync(join(root, ".playdreams", "var", "jen", "art-direction.json"), artDirection);
  }
  return root;
}
// The `created` event registration.mjs review() appends for a reviewed bake.
const bake = (artId = "a-tint-1") => ({
  type: "created",
  artId,
  character: "hero",
  origin: "derived",
  parents: [],
  file: { path: "hero/revs/.drafts/r1/model.glb", sha256: SHA, bytes: 4, kind: "model" },
  generator: { tool: "Blender", op: "bake_tint", params: { revision: "r1" } },
  cost: { basis: "free", estUsd: 0, actualUsd: 0 },
});
const folded = (root, artId = "a-tint-1") => foldEvents(readEvents(root).events).get(artId);

test("a reviewed bake's folded record carries the actor and the art-direction fingerprint", (t) => {
  const doc = JSON.stringify({ palette: { sea: "#2f6fb0" } });
  const root = repo(t, doc);
  stampedAppend(root, STUDIO_UI_ACTOR)(bake());
  const rec = folded(root);
  assert.equal(rec.actor.type, "human");
  assert.equal(rec.actor.name, "studio-ui");
  assert.equal(rec.actor.via, "studio-ui");
  const prefix = createHash("sha256").update(doc).digest("hex").slice(0, 8);
  assert.equal(rec.artDirectionFingerprint, prefix);
});

test("the fingerprint is read at write time, so an art-direction edit changes the next stamp", (t) => {
  const root = repo(t, "{}");
  const append = stampedAppend(root, JEN_LINK_ACTOR);
  append(bake("a-tint-1"));
  writeFileSync(join(root, ".playdreams", "var", "jen", "art-direction.json"), '{"v":2}');
  append(bake("a-tint-2"));
  const [a, b] = [folded(root, "a-tint-1"), folded(root, "a-tint-2")];
  assert.notEqual(a.artDirectionFingerprint, b.artDirectionFingerprint);
  assert.equal(
    b.artDirectionFingerprint,
    createHash("sha256").update('{"v":2}').digest("hex").slice(0, 8),
  );
  assert.deepEqual([b.actor.type, b.actor.name], ["agent", "jen"]);
});

test("with no art-direction file the fingerprint is null and the actor is still set", (t) => {
  const root = repo(t);
  stampedAppend(root, JEN_LINK_ACTOR)(bake());
  const rec = folded(root);
  assert.equal(rec.artDirectionFingerprint, null);
  assert.deepEqual([rec.actor.type, rec.actor.name, rec.actor.via], ["agent", "jen", "mcp"]);
});

test("appending with no actor throws NO_ACTOR and writes nothing", (t) => {
  const root = repo(t);
  for (const actor of [undefined, null, "user", {}, { type: "" }, { name: "jen" }])
    assert.throws(() => stampedAppend(root, actor)(bake()), { code: "NO_ACTOR" });
  assert.throws(() => lineageStamp({ repoRoot: root }), { code: "NO_ACTOR" });
  assert.equal(readEvents(root).events.length, 0);
});

test("the stamp wins over an actor or fingerprint inside the event", (t) => {
  const root = repo(t);
  const spoof = {
    actor: { type: "human", name: "owner", via: "cli" },
    artDirectionFingerprint: "ffffffff",
  };
  stampedAppend(root, JEN_LINK_ACTOR)({ ...bake(), ...spoof });
  const rec = folded(root);
  assert.deepEqual([rec.actor.type, rec.actor.name], ["agent", "jen"]);
  assert.equal(rec.artDirectionFingerprint, null);
  // Only the harness actor fields are kept.
  const stamp = lineageStamp({ repoRoot: root, actor: { ...STUDIO_UI_ACTOR, note: "<x>" } });
  assert.deepEqual(Object.keys(stamp.actor).sort(), ["name", "type", "via"]);
});
