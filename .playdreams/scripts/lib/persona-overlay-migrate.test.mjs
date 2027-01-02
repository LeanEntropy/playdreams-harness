import assert from "node:assert/strict";
import { test } from "node:test";
import { extractOverlay } from "./persona-overlay-migrate.mjs";

const t = (lines) => `${lines.join("\n")}\n`;
const BODY = ["# Civi", "", "## Decisions", "- decide once", "", "## Style", "- be brief", ""];
const LEGACY = t(["---", "name: civi", "description: d", "role: designer", "---", ...BODY]);
const ROLE = t(["---", "name: civi", "layer: role", "---", ...BODY, "{{> one-question}}"]);
const withAfter = (text, anchor, add) => {
  const l = text.split("\n");
  l.splice(l.indexOf(anchor) + 1, 0, ...add);
  return l.join("\n");
};

test("1: a legacy persona plus one bullet puts the bullet under ## Decisions", () => {
  const ours = withAfter(LEGACY, "- decide once", ["- always ask about monetization"]);
  const r = extractOverlay({ ours, base: LEGACY, theirs: ROLE });
  assert.equal(r.overlay, "## Decisions\n- always ask about monetization\n");
  assert.equal(r.kept, 1);
});

test("2: a role layer plus an inline bullet gives the same result", () => {
  const ours = withAfter(ROLE, "- decide once", ["- always ask about monetization"]);
  const theirs = ROLE.replace("- be brief", "- be brief and kind");
  const r = extractOverlay({ ours, base: ROLE, theirs });
  assert.equal(r.overlay, "## Decisions\n- always ask about monetization\n");
});

test("3: a stale-base block equal to upstream text is dropped whole", () => {
  const upstreamBlock = ["- upstream added this", "- and this"];
  const theirs = withAfter(ROLE, "- be brief", upstreamBlock);
  const ours = withAfter(withAfter(LEGACY, "- be brief", upstreamBlock), "- decide once", [
    "- mine",
  ]);
  const r = extractOverlay({ ours, base: LEGACY, theirs });
  assert.equal(r.overlay, "## Decisions\n- mine\n");
  assert.equal(r.dropped, 1);
  // Only part of a block in upstream: kept WHOLE, never filtered line by line.
  const mixed = withAfter(LEGACY, "- be brief", ["- upstream added this", "- my own line"]);
  const r2 = extractOverlay({ ours: mixed, base: LEGACY, theirs });
  assert.equal(r2.overlay, "## Style\n- upstream added this\n- my own line\n");
});

test("4: an inserted fenced block and a nested list stay byte-exact", () => {
  const base = withAfter(LEGACY, "- be brief", ["```js", "start();", "```"]);
  const theirs = withAfter(ROLE, "- be brief", ["```js", "start();", "```", "- parent", "}"]);
  const fenced = ["```js", "mine();", "```"];
  const ours = withAfter(base, "- be brief", fenced);
  const r = extractOverlay({ ours, base, theirs });
  assert.equal(r.overlay, `## Style\n${fenced.join("\n")}\n`);
  const nested = ["- parent", "  - child of mine", "}"];
  const ours2 = withAfter(base, "- decide once", nested);
  assert.equal(
    extractOverlay({ ours: ours2, base, theirs }).overlay,
    `## Decisions\n${nested.join("\n")}\n`,
  );
  const after = withAfter(base, "```", []).replace(
    "start();\n```\n",
    `start();\n\`\`\`\n${fenced.join("\n")}\n`,
  );
  assert.equal(
    extractOverlay({ ours: after, base, theirs }).overlay,
    `## Style\n${fenced.join("\n")}\n`,
  );
});

test("5-7: a deletion, a frontmatter edit, or an over-cap result returns null", () => {
  assert.equal(
    extractOverlay({ ours: LEGACY.replace("- be brief\n", ""), base: LEGACY, theirs: ROLE }),
    null,
  );
  assert.equal(
    extractOverlay({
      ours: LEGACY.replace("- be brief", "- be terse"),
      base: LEGACY,
      theirs: ROLE,
    }),
    null,
    "a modified line",
  );
  const fm = withAfter(LEGACY, "role: designer", ["model: haiku"]);
  assert.equal(extractOverlay({ ours: fm, base: LEGACY, theirs: ROLE }), null);
  const big = Array.from({ length: 31 }, (_, i) => `- line ${i}`);
  assert.equal(
    extractOverlay({ ours: withAfter(LEGACY, "- be brief", big), base: LEGACY, theirs: ROLE }),
    null,
  );
});

test("an existing overlay keeps its lines; a block already in it is not duplicated", () => {
  const ours = withAfter(LEGACY, "- decide once", ["- mine"]);
  const existingOverlay = "## Decisions\n- mine\n\n## Style\n- older\n";
  const r = extractOverlay({ ours, base: LEGACY, theirs: ROLE, existingOverlay });
  assert.equal(r.overlay, existingOverlay);
  const r2 = extractOverlay({
    ours: withAfter(LEGACY, "- decide once", ["- newer"]),
    base: LEGACY,
    theirs: ROLE,
    existingOverlay,
  });
  assert.equal(r2.overlay, "## Decisions\n- mine\n- newer\n\n## Style\n- older\n");
});

test("not a role layer upstream, or no base: null", () => {
  const ours = withAfter(LEGACY, "- decide once", ["- mine"]);
  assert.equal(extractOverlay({ ours, base: LEGACY, theirs: LEGACY }), null);
  assert.equal(extractOverlay({ ours, base: null, theirs: ROLE }), null);
});
