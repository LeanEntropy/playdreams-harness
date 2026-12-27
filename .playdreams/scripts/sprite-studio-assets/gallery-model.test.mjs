// The Gallery's 3D-model markup (gallery-model.js): the card media, the drawer host and the
// "Model" facts block — counts, notices, and every file-authored string escaped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { countText, modelDrawerMedia, modelFactsBlock, modelTileMedia } from "./gallery-model.js";

const SHA = "a".repeat(64);

test("counts read compactly", () => {
  assert.equal(countText(950), "950");
  assert.equal(countText(12_345), "12.3k");
  assert.equal(countText(1_250_000), "1.3M");
  assert.equal(countText(null), "");
});

test("a card shows the cube, the 3D badge and the triangle count; a thumbnail only when known", () => {
  const bare = modelTileMedia({ pathId: "p-1", sha256: SHA, rev: SHA, triangles: 2400 });
  assert.match(bare, /g-mcube/);
  assert.match(bare, />3D</);
  assert.match(bare, /2\.4k tris/);
  assert.doesNotMatch(bare, /g-mthumb/);
  const thumb = modelTileMedia({ pathId: "p-1", sha256: SHA, rev: SHA, thumb: "t1" });
  assert.match(thumb, /data-src="\/api\/art-studio\/gallery\/preview\/p-1\//);
});

test("the drawer host carries the version; the facts block escapes file text", () => {
  assert.match(
    modelDrawerMedia({ pathId: "p-1", sha256: SHA, rev: SHA }),
    /data-model-sha="a{64}"/,
  );
  const html = modelFactsBlock({
    status: "ok",
    format: "glb",
    bytes: 2 * 1024 * 1024,
    triangles: { drawn: 2000, unique: 1000 },
    animations: [{ name: "<b>run</b>", durationSec: 1.5 }],
    boundsM: { x: 1, y: 2, z: 0.5, quality: "approx" },
    extensions: { decoders: ["draco"], unsupported: [] },
    externalResources: true,
  });
  assert.match(html, /2\.0 MB/);
  assert.match(html, /2k <span class="dim">\(1k in the file\)/);
  assert.match(html, /&lt;b&gt;run&lt;\/b&gt;/);
  assert.match(html, /1 × 2 × 0\.5 m/);
  assert.match(html, /outside it/);
  assert.match(modelFactsBlock({ status: "pending" }), /Reading the model/);
  assert.match(modelFactsBlock({ status: "invalid" }), /not a valid glTF/);
});
