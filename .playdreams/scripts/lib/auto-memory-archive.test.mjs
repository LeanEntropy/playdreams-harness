import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCK_BEGIN, lineKey, parseArchive, renderArchive } from "./auto-memory-archive.mjs";

const e = (body) => ({ key: lineKey(body), body });

test("fresh render has a title and round-trips through parse", () => {
  const text = renderArchive({ before: "", entries: [e("- [A](a.md) — x")], after: "" }, "\n", {
    fresh: true,
  });
  assert.match(text, /^# Archived memory entries\n\n/);
  const p = parseArchive(text);
  assert.equal(p.ok, true);
  assert.deepEqual(p.entries, [e("- [A](a.md) — x")]);
  assert.equal(renderArchive(p, "\n", { fresh: false }), text, "render(parse(x)) === x");
});

test("content outside the block is preserved byte for byte, CRLF included", () => {
  const text = `notes\r\n${BLOCK_BEGIN}\r\n<!-- /harness:auto-memory-archive -->\r\ntail\r\n`;
  const p = parseArchive(text);
  assert.equal(p.before, "notes\r\n");
  assert.equal(p.after, "tail\r\n");
  const out = renderArchive({ ...p, entries: [e("- [B](b.md) — y")] }, "\r\n", { fresh: false });
  assert.ok(out.startsWith("notes\r\n") && out.endsWith("tail\r\n"));
  assert.ok(!out.replace(/\r\n/g, "").includes("\n"), "every line ends CRLF");
});

test("any edit inside the block is refused", () => {
  const good = renderArchive({ before: "", entries: [e("- [A](a.md) — x")], after: "" }, "\n", {
    fresh: true,
  });
  for (const bad of [
    good.replace("— x", "— y"),
    good.replace(/key:[0-9a-f]{4}/, "key:0000"),
    good.replace(BLOCK_BEGIN, `${BLOCK_BEGIN}\nstray`),
    good.replace("<!-- /harness:auto-memory-archive -->", ""),
  ]) {
    assert.equal(parseArchive(bad).ok, false);
  }
});

test("no block yet: ok with no entries, the whole text is `before`", () => {
  assert.deepEqual(parseArchive("# mine\n"), {
    ok: true,
    before: "# mine\n",
    entries: [],
    after: "",
  });
});
