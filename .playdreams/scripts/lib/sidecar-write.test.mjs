// @policy-test
// The one-writer rule: every install sidecar write registers its upstream bytes as pending, which is
// what lets a hand resolution advance the merge base. A second, direct .harness-new write would
// silently skip that registration — this pins that install-into.mjs and lib/install-held-group.mjs
// write sidecars only through writeSidecar.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { writeSidecar } from "./sidecar-write.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = [join(HERE, "..", "install-into.mjs"), join(HERE, "install-held-group.mjs")];

const code = (text) =>
  text
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");

test("install-into.mjs and install-held-group.mjs write sidecars only through writeSidecar", () => {
  for (const file of FILES) {
    const src = code(readFileSync(file, "utf8"));
    assert.match(src, /writeSidecar\(\{/, `${file} calls writeSidecar`);
    // Identifiers bound to a .harness-new path, e.g. `const side = dst + ".harness-new"`.
    const bound = [...src.matchAll(/(?:const|let|var)\s+(\w+)\s*=[^;\n]*harness-new/g)].map(
      (m) => m[1],
    );
    for (const m of src.matchAll(/writeFileSync\(\s*([^,]+),/g)) {
      const target = m[1];
      assert.ok(!target.includes("harness-new"), `${file}: direct sidecar write ${m[0]}`);
      for (const id of bound)
        assert.ok(!new RegExp(`\\b${id}\\b`).test(target), `${file}: sidecar write via ${id}`);
    }
  }
});

test("writeSidecar writes <dst>.harness-new and registers upstream's bytes, not the data", () => {
  const writes = new Map();
  const regs = [];
  const fsLike = { mkdirSync: () => {}, writeFileSync: (p, d) => writes.set(p, d) };
  const side = writeSidecar({
    fsLike,
    dst: "p/x.mjs",
    data: "merged candidate",
    destRel: "x.mjs",
    theirs: "upstream",
    register: (rel, t) => regs.push([rel, t]),
  });
  assert.equal(side, "p/x.mjs.harness-new");
  assert.equal(writes.get("p/x.mjs.harness-new"), "merged candidate");
  assert.deepEqual(regs, [["x.mjs", "upstream"]]);
  writeSidecar({ fsLike, dst: "p/y.mjs", data: "d", destRel: "y.mjs", theirs: "t" });
  assert.equal(regs.length, 1, "no register function: nothing registered");
});
