import assert from "node:assert/strict";
import { test } from "node:test";
import { renderBlock } from "../companion-blocks.mjs";
import { validateSession } from "../companion-sessions.mjs";
import { changeLabel, decisionTableWarnings } from "./companion-decision-table.mjs";

const table = (rows) => ({ type: "decision-table", id: "polish", default: "Yes", rows });
const row = (over = {}) => ({ id: "r1", proposal: "Add a **glow** to day 7", ...over });
const rowHtml = (html, id) =>
  html.split('<div class="dt-row').find((x) => x.includes(`data-ref="polish/${id}"`)) ?? "";

test("a plain row renders its default pre-selected and no change label", () => {
  const html = renderBlock(table([row()]), "session:s1");
  assert.match(html, /class="rv on" data-v="Yes"/);
  assert.match(html, /data-preset="Yes"/);
  assert.match(html, /data-ref="polish\/r1"/);
  assert.match(html, /<strong>glow<\/strong>/);
  assert.doesNotMatch(html, /DESIGN — not built/);
});

test("a row with changesClauses prints the label and has no pre-selected option", () => {
  const html = renderBlock(
    table([row(), row({ id: "r2", feature: "F-DAILY-STREAK", changesClauses: ["B16.1", "B8.1"] })]),
    "session:s1",
  );
  const r2 = rowHtml(html, "r2");
  assert.ok(r2.includes("CHANGE TO F-DAILY-STREAK DESIGN — not built"), r2);
  assert.match(r2, /changes clauses: B16\.1, B8\.1/);
  assert.doesNotMatch(r2, /rv on|data-preset/);
  assert.match(
    rowHtml(html, "r1"),
    /class="rv on" data-v="Yes"/,
    "the plain row keeps its default",
  );
  // a row-level default is dropped too
  const own = renderBlock(
    table([row({ default: "Yes", feature: "F", changesClauses: ["C1"] })]),
    "x",
  );
  assert.doesNotMatch(own, /rv on|data-preset/);
});

test("rows without changesClauses render unchanged (empty list and feature alone are no-ops)", () => {
  const base = renderBlock(table([row()]), "s");
  assert.equal(renderBlock(table([row({ changesClauses: [] })]), "s"), base);
  assert.equal(renderBlock(table([row({ feature: "F-DAILY-STREAK" })]), "s"), base);
});

test("default options are Yes/No; no default means nothing is pre-selected", () => {
  const html = renderBlock({ type: "decision-table", rows: [row()] }, "s");
  assert.match(html, /data-v="Yes"/);
  assert.match(html, /data-v="No"/);
  assert.doesNotMatch(html, /rv on|data-preset/);
  assert.match(html, /data-ref="decisions\/r1"/);
});

test("schema warnings: changesClauses shape and a missing feature; sessions surface them", () => {
  assert.deepEqual(decisionTableWarnings(table([row()])), []);
  const w = decisionTableWarnings(
    table([row({ changesClauses: "B1" }), row({ id: "r2", changesClauses: ["B1"] })]),
  );
  assert.ok(w.some((x) => /row r1: changesClauses must be an array/.test(x)));
  assert.ok(w.some((x) => /row r2: changesClauses without a feature/.test(x)));
  const sw = validateSession({
    id: "s1",
    mode: "reference",
    blocks: [table([row({ changesClauses: ["B1"] })])],
  });
  assert.ok(
    sw.some((x) => /session s1 decision-table row r1: changesClauses without a feature/.test(x)),
  );
  assert.equal(changeLabel(""), "CHANGE TO ? DESIGN — not built");
});
