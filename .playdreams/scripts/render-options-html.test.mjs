import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { renderOptions } from "./render-options-html.mjs";

function tmpOut() {
  const dir = makeTempDir("render-options-");
  return { out: join(dir, "round.html"), dir };
}

test("renderOptions writes HTML containing image tiles with payload refs", () => {
  const { out, dir } = tmpOut();
  try {
    const round = [
      {
        optionId: "A",
        round: 1,
        payloadKind: "image",
        payloadRef: "art/a.png",
        verdict: "keep",
        comment: "best pick",
      },
      {
        optionId: "B",
        round: 1,
        payloadKind: "image",
        payloadRef: "art/b.png",
        verdict: "reject",
        comment: "",
      },
    ];
    const written = renderOptions(round, out);
    assert.equal(written, out, "returns the written path");

    const html = readFileSync(out, "utf8");
    assert.match(html, /^<!doctype html>/i);
    assert.match(html, /<\/html>\s*$/i);
    // Both image refs are rendered as <img src=...>.
    assert.match(html, /<img[^>]+src="art\/a\.png"/);
    assert.match(html, /<img[^>]+src="art\/b\.png"/);
    // Option ids, comment, and verdict badges present.
    assert.match(html, />A</);
    assert.match(html, />B</);
    assert.match(html, /best pick/);
    assert.match(html, /badge-keep/);
    assert.match(html, /badge-reject/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("renderOptions renders non-image payloadKind as a text ref", () => {
  const { out, dir } = tmpOut();
  try {
    const round = [
      { optionId: "X", round: 2, payloadKind: "text", payloadRef: "options/x.md", verdict: "" },
    ];
    renderOptions(round, out);
    const html = readFileSync(out, "utf8");
    // No <img>; the ref shows as text instead.
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /options\/x\.md/);
    assert.match(html, /badge-pending/); // empty verdict -> pending
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
