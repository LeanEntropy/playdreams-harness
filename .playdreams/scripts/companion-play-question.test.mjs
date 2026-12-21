import assert from "node:assert/strict";
import test from "node:test";
import { renderBlock } from "./companion-blocks.mjs";
import { renderRoundPage } from "./render-companion-site.mjs";

test("play block: iframe to the project-relative export + offline hint + review control", () => {
  const html = renderBlock(
    { type: "play", src: "export/web/index.html", caption: "try the new jump" },
    "page:playtest-1",
  );
  assert.match(html, /<iframe class="play-frame" src="\.\.\/\.\.\/\.\.\/export\/web\/index\.html"/);
  assert.match(html, /play-offline/);
  assert.match(html, /data-scope="page:playtest-1"/);
  assert.match(html, /data-ref="export\/web\/index\.html"/);
});

test("play block: review:false drops the control", () => {
  const html = renderBlock({ type: "play", src: "export/web/index.html", review: false }, "p");
  assert.ok(!html.includes('class="review"'));
});

test("question choice: one .rv per option, answers ride the reply channel via ref=id", () => {
  const html = renderBlock(
    {
      type: "question",
      id: "jump-feel",
      q: "Which jump feels best?",
      kind: "choice",
      options: ["A", "B", "C"],
    },
    "round:9",
  );
  assert.match(html, /data-ref="jump-feel"/);
  assert.equal((html.match(/class="rv"/g) || []).length, 3);
  assert.match(html, /data-v="A"/);
});

test("question scale: defaults to 1..5 buttons", () => {
  const html = renderBlock(
    { type: "question", id: "fun", q: "How fun was it?", kind: "scale" },
    "round:9",
  );
  assert.equal((html.match(/class="rv"/g) || []).length, 5);
  assert.match(html, /data-v="5"/);
});

test("question text: no option buttons, just the answer input", () => {
  const html = renderBlock({ type: "question", id: "notes", q: "What confused you?" }, "round:9");
  assert.equal((html.match(/class="rv"/g) || []).length, 0);
  assert.match(html, /placeholder="your answer…"/);
});

test('question reply control uses a multi-line <textarea class="cm"> (bQuestion)', () => {
  const html = renderBlock({ type: "question", id: "notes", q: "What confused you?" }, "round:9");
  assert.match(html, /<textarea class="cm"/, "bQuestion renders a multi-line textarea");
  assert.doesNotMatch(html, /<input class="cm"/, "bQuestion no longer uses a single-line input");
  // the kind-dependent placeholder is carried onto the textarea
  assert.match(html, /placeholder="your answer…"/);
});

test("round card payloadKind=card renders markdown body instead of a raw ref", () => {
  const page = renderRoundPage(3, [
    {
      ts: "2026-06-10T00:00:00Z",
      agent: "civi",
      round: 3,
      optionId: "A",
      payloadKind: "card",
      payloadRef: "",
      verdict: "",
      comment: "**Curve A** — slow start, steep end",
    },
  ]);
  assert.match(page, /card-body/);
  assert.match(page, /<strong>Curve A<\/strong>/);
  assert.ok(!page.includes('<pre class="ref">'));
});
