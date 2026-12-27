// The 3D viewer's texture toggle and wireframe (model-materials.js), on plain objects: clay per
// side, multi-material arrays keep their length, originals restored by identity, Points/Lines
// untouched, wireframe on whichever set is showing, clay disposed only at the end.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMaterialSwap } from "./model-materials.js";

const mat = (name, side = 0) => ({ name, side, wireframe: false });
function sceneOf() {
  const a = { isMesh: true, material: mat("a") };
  const b = { isMesh: true, material: [mat("b0"), mat("b1", 2)] };
  const pts = { isPoints: true, material: mat("p") };
  const kids = [a, b, pts];
  return { a, b, pts, root: { traverse: (fn) => kids.forEach(fn) } };
}
const clayMaker = () => {
  const made = [];
  return {
    made,
    make: (side) => {
      const c = {
        clay: true,
        side,
        wireframe: false,
        disposed: false,
        dispose() {
          this.disposed = true;
        },
      };
      made.push(c);
      return c;
    },
  };
};

test("textures off swaps in clay per side; on restores the very same originals", () => {
  const s = sceneOf();
  const origA = s.a.material;
  const origB = s.b.material;
  const k = clayMaker();
  const sw = createMaterialSwap(s.root, k.make);
  sw.setTextures(false);
  assert.equal(s.a.material.clay, true);
  assert.equal(s.b.material.length, 2);
  assert.equal(s.b.material[0], s.a.material, "one clay per side is shared");
  assert.equal(s.b.material[1].side, 2);
  assert.equal(s.pts.material.name, "p", "points keep theirs");
  sw.setTextures(true);
  assert.equal(s.a.material, origA);
  assert.equal(s.b.material, origB);
  assert.equal(k.made.length, 2);
  assert.ok(
    k.made.every((c) => !c.disposed),
    "clay lives until dispose",
  );
});

test("wireframe follows the showing set and the originals' own flags come back", () => {
  const s = sceneOf();
  s.b.material[1].wireframe = true; // authored wireframe
  const k = clayMaker();
  const sw = createMaterialSwap(s.root, k.make);
  sw.setWireframe(true);
  assert.equal(s.a.material.wireframe, true);
  sw.setTextures(false);
  assert.ok(k.made.every((c) => c.wireframe));
  sw.setWireframe(false);
  assert.ok(k.made.every((c) => !c.wireframe));
  sw.setTextures(true);
  assert.equal(s.a.material.wireframe, false);
  assert.equal(s.b.material[1].wireframe, true, "authored flag kept");
  sw.setWireframe(true);
  sw.dispose();
  assert.equal(s.a.material.wireframe, false);
  assert.equal(s.b.material[1].wireframe, true);
  assert.ok(k.made.every((c) => c.disposed));
  assert.deepEqual(sw.state(), { textures: true, wireframe: true });
});

test("dispose while clay is showing restores originals first", () => {
  const s = sceneOf();
  const origA = s.a.material;
  const sw = createMaterialSwap(s.root, clayMaker().make);
  sw.setTextures(false);
  sw.dispose();
  assert.equal(s.a.material, origA);
});
