// Chat text: paragraphs, lists, code, inline marks, links — and artist/agent text is data, never HTML.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseBlocks, parseInline, renderText, safeHref } from "./studio-chat-text.js";

test("paragraphs, bullet and numbered lists with one nested level, and fenced code", () => {
  assert.deepEqual(
    parseBlocks(
      "Done.\nTwo takes.\n\n- a\n* b\n  more b\n  - b.1\n  - b.2\n\n1. one\n2) two\n```\n<x>\n```\nend",
    ),
    [
      { type: "p", lines: ["Done.", "Two takes."] },
      {
        type: "ul",
        items: [
          { text: "a", sub: [] },
          { text: "b more b", sub: ["b.1", "b.2"] },
        ],
      },
      {
        type: "ol",
        items: [
          { text: "one", sub: [] },
          { text: "two", sub: [] },
        ],
      },
      { type: "code", text: "<x>" },
      { type: "p", lines: ["end"] },
    ],
  );
  assert.deepEqual(parseBlocks(""), []);
  assert.deepEqual(parseBlocks(undefined), []);
});

test("inline code, bold, italic and links; unclosed markers stay literal", () => {
  assert.deepEqual(parseInline("run `art_list` **now** *or* _soon_ `x 2*3*4 snake_case_name"), [
    { t: "text", v: "run " },
    { t: "code", v: "art_list" },
    { t: "text", v: " " },
    { t: "strong", v: "now" },
    { t: "text", v: " " },
    { t: "em", v: "or" },
    { t: "text", v: " " },
    { t: "em", v: "soon" },
    { t: "text", v: " `x 2*3*4 snake_case_name" },
  ]);
  assert.deepEqual(parseInline("see [docs](https://example.com/a) or https://example.com/b."), [
    { t: "text", v: "see " },
    { t: "link", v: "docs", href: "https://example.com/a" },
    { t: "text", v: " or " },
    { t: "link", v: "https://example.com/b", href: "https://example.com/b" },
    { t: "text", v: "." },
  ]);
});

test("only http(s) URLs become links", () => {
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("data:text/html,x"), null);
  assert.equal(safeHref("/relative"), null);
  assert.deepEqual(parseInline("[x](javascript:alert(1))")[0].t, "text");
});

// A minimal document: just enough to see that every string lands as a text node.
function fakeDoc() {
  const node = (tag) => ({
    tag,
    children: [],
    attrs: {},
    _text: null,
    append(...c) {
      this.children.push(...c);
    },
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    set textContent(v) {
      this._text = String(v);
    },
    get html() {
      return `<${tag}>${this._text ?? this.children.map((c) => c.html).join("")}</${tag}>`;
    },
  });
  return {
    createDocumentFragment: () => node("#frag"),
    createElement: node,
    createTextNode: (v) => ({ text: v, html: `"${v}"` }),
  };
}
const tags = (n) => (n.tag ? [n.tag, ...n.children.flatMap(tags)] : []);
const find = (n, tag) =>
  n.tag === tag ? n : (n.children ?? []).map((c) => find(c, tag)).find(Boolean);

test("markup in a message is rendered as literal text, never as elements", () => {
  const evil = "<img src=x onerror=alert(1)>\n- <script>alert(2)</script>\n`<b>`";
  const frag = renderText(evil, fakeDoc());
  const html = frag.html;
  assert.match(html, /"<img src=x onerror=alert\(1\)>"/, "a text node, not an <img>");
  assert.match(html, /<li>"<script>alert\(2\)<\/script>"<\/li>/);
  assert.match(html, /<code><b><\/code>/, "inline code keeps its text via textContent");
  for (const t of tags(frag)) assert.ok(["#frag", "p", "ul", "li", "code", "br"].includes(t), t);
});

test("links open in a new tab without an opener; code blocks carry a copy button", () => {
  const frag = renderText("go [here](https://example.com)\n\n```\nnpm test\n```", fakeDoc());
  const a = find(frag, "a");
  assert.deepEqual(a.attrs, {
    href: "https://example.com/",
    target: "_blank",
    rel: "noopener noreferrer",
  });
  assert.equal(a._text, "here");
  const copy = find(frag, "button");
  assert.equal(copy._text, "Copy");
  assert.equal(find(frag, "pre").html, "<pre><code>npm test</code></pre>");
});

test("no chat module writes HTML", () => {
  for (const f of [
    "studio-chat.js",
    "studio-chat-view.js",
    "studio-chat-rows.js",
    "studio-chat-text.js",
    "studio-approval.js",
  ]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\.innerHTML|\.outerHTML|insertAdjacentHTML\(|document\.write\(/, f);
  }
});
