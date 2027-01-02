// The Gallery's source markup: "No source recorded" in the drawer and as a card badge, the No source
// chip, the form's kinds matching art-source.mjs, and every value escaped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { KIND_NAMES } from "../art-source.mjs";
import { SOURCE_KIND_OPTIONS, sourceBlock, sourceForm } from "./gallery-source-view.js";
import { renderDetail, renderFilters, renderGrid } from "./gallery-view.js";

test("the drawer says No source recorded and offers Set source; a source shows its parent link", () => {
  const none = renderDetail({ artId: "a-1", file: { path: "art/a.png" } }, { source: null });
  assert.match(
    none,
    /<dt>Source<\/dt><dd><span class="g-src" data-source-of="a-1"><span class="g-nosrc">No source recorded<\/span>/,
  );
  assert.match(none, /data-action="art_set_source" data-source-edit="a-1">Set source</);
  const d = sourceBlock("a-2", {
    kind: "derived",
    label: "Cut out or cropped from",
    artId: "a-1",
    note: "<b>x</b>",
  });
  assert.match(d, /data-art="a-1"/);
  assert.match(d, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(d, />Change</);
});

test("cards badge a missing source; the No source chip has its count", () => {
  const grid = renderGrid([
    { artId: "a-1", path: "art/a.png", noSource: true },
    { artId: "a-2", path: "art/b.png" },
  ]);
  assert.equal((grid.match(/g-cb-nosrc/g) ?? []).length, 1);
  assert.match(grid, /aria-label="No source recorded"/);
  const f = renderFilters({ category: { nosource: 4 } }, { category: "" }, null);
  assert.match(f, /data-category="nosource"[^>]*>No source <span class="n">4<\/span>/);
});

test("the form offers exactly the server's kinds, the parent only for derived", () => {
  assert.deepEqual(
    SOURCE_KIND_OPTIONS.map(([k]) => k),
    KIND_NAMES,
  );
  const form = sourceForm("a-1", { kind: "derived", artId: "a-9" });
  assert.match(form, /<option value="derived" selected>/);
  assert.match(form, /<span class="g-srcparent"><label/);
  assert.match(form, /value="a-9"/);
  assert.match(sourceForm("a-1", null), /<span class="g-srcparent" hidden>/);
});

test("after a source change the drawer's Parents and Children cells repaint", async () => {
  const { patchLineage, lineageLinks } = await import("./gallery-source-view.js");
  const cell = (name) => ({ textContent: name, nextElementSibling: { innerHTML: "old" } });
  const rows = [cell("Path"), cell("Parents"), cell("Children")];
  patchLineage({ querySelectorAll: () => rows }, { parents: ["a-1"], children: [] });
  assert.equal(rows[0].nextElementSibling.innerHTML, "old");
  assert.equal(
    rows[1].nextElementSibling.innerHTML,
    '<a href="#" class="g-link" data-art="a-1">a-1</a>',
  );
  assert.equal(rows[2].nextElementSibling.innerHTML, '<span class="dim">none</span>');
  assert.match(lineageLinks(['a-"x']), /data-art="a-&quot;x"/);
});
