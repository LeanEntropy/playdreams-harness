// Source maps in a finished build: what counts as one, and what must not.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hasInlineMap, isMapFile, mapsIn, withoutMapLink } from "./source-maps.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const MAP = JSON.stringify({ version: 3, sources: ["a.ts"], sourcesContent: ["x"], mappings: "A" });
const INLINE = "//# sourceMappingURL=data:application/json;base64,e30K";
const FILES = {
  "a.js": "run()\n//# sourceMappingURL=a.js.map\n",
  "a.js.map": MAP,
  "b.css.map": MAP,
  "c.CJS.MAP": MAP,
  "odd.map": MAP, // any name, judged by what it holds
  "indexed.map": JSON.stringify({
    version: 3,
    sections: [{ offset: { line: 0, column: 0 }, map: JSON.parse(MAP) }],
  }),
  "bom.map": `\ufeff${MAP}`,
  "guarded.map": `)]}'\n${MAP}`,
  "cut.map": MAP.slice(0, -1), // damaged, still readable
  "levels/one.map": "( 0 0 0 ) brush", // a game's own level
  "levels/two.map": JSON.stringify({ version: 3, tiles: [1] }),
  "levels/three.map": JSON.stringify({ version: 1, name: "lvl", sections: [{ id: 1 }] }),
  "levels/four.map": JSON.stringify({ version: 2, mappings: { jump: "space" } }),
  "levels/five.map": JSON.stringify({ version: 3, sections: [{ id: 1 }], mappings: {} }),
  "levels/six.map": JSON.stringify({ version: 2, mappings: "AAAA" }),
  "in.js": `run()\n${INLINE}`,
  "in.css": "a{}\n/*# sourceMappingURL=data:application/json;base64,e30K */",
  "in.html": `<script>run()\n${INLINE}\n</script>`,
  "quoted.js": 'run()\n//# sourceMappingURL=data:application/json;charset="utf-8";base64,e30K',
  "eval.js":
    'eval("x\\n//# sourceMappingURL=data:application/json;charset=\\"utf-8\\";base64,e30K")',
  "upper.js": "run()\n//# sourceMappingURL=DATA:application/json;base64,e30K",
  "maker2.js": 'x = "//# sourceMappingURL=data:application/json;charset=" + c + ";base64," + y',
  "maker.js": 'x = "//# sourceMappingURL=data:application/json;base64," + y',
};
const dir = makeTempDir("source-maps-");
for (const [f, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(dir, f)), { recursive: true });
  writeFileSync(join(dir, f), text);
}

test("a map is known by its name or its contents, and a game's level file is not one", () => {
  const maps = Object.keys(FILES).filter((f) => isMapFile(join(dir, f)));
  assert.deepEqual(maps, [
    "a.js.map",
    "b.css.map",
    "c.CJS.MAP",
    "odd.map",
    "indexed.map",
    "bom.map",
    "guarded.map",
    "cut.map",
  ]);
  assert.equal(isMapFile(join(dir, "missing.map")), true, "unreadable: never sent");
});

test("a map inside a script, a style sheet or a page is found; code that builds one is not", () => {
  const inline = Object.keys(FILES).filter((f) => hasInlineMap(join(dir, f)));
  assert.deepEqual(inline, ["in.js", "in.css", "in.html", "quoted.js", "eval.js", "upper.js"]);
});

test("mapsIn lists both kinds", () => {
  assert.equal(mapsIn(dir).length, 14);
});

// Node 18.17 to 20.11 name the folder of an entry `path`; only later versions add `parentPath`.
test("mapsIn works on a Node whose entries have no parentPath", () => {
  const code = `
    import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const real = fs.readdirSync;
    fs.readdirSync = (p, o) => real(p, o).map((e) => o?.withFileTypes
      ? { name: e.name, path: e.parentPath ?? e.path, isDirectory: () => e.isDirectory() } : e);
    syncBuiltinESMExports();
    const { mapsIn } = await import(${JSON.stringify(new URL("./source-maps.mjs", import.meta.url).href)});
    console.log(mapsIn(${JSON.stringify(dir)}).length);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(r.stdout.trim(), "14", r.stderr);
});

test("only a link on the last line is removed, and every other byte stays", () => {
  const bytes = Buffer.from([0xff, 0x61, 0xc3, 0x28]);
  const js = Buffer.concat([bytes, Buffer.from("\n//# sourceMappingURL=a.js.map\n")]);
  assert.deepEqual(withoutMapLink(js), Buffer.concat([bytes, Buffer.from("\n")]));
  const css = Buffer.from("a{}\n/*# sourceMappingURL=a.css.map */");
  assert.equal(String(withoutMapLink(css)), "a{}\n");
  for (const keep of [
    "x = `\n//# sourceMappingURL=a.js.map\n`;",
    "//# sourceMappingURL=a.js.map\nrun()",
    'x = "//# sourceMappingURL=a.js.map"',
    "x=1//# sourceMappingURL=a.js.map",
    INLINE,
  ])
    assert.equal(String(withoutMapLink(Buffer.from(keep))), keep);
});
