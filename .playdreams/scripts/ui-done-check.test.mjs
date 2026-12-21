// ui-done-check: one corner-radius scale, one accent colour, and the states the screen's pattern
// spec requires — on a resolved ui-spec.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { accentFamilies, checkUiDone, hueFamilies, main, radiusScale } from "./ui-done-check.mjs";

const BRONZE = "#9d6232";
const GREEN = "#3fa94e";
const BLUE = "#2f6fd6";

function spec({ radii = [20], buttons = [GREEN], panels = 2, ids = [] } = {}) {
  const styles = { panel: { bg_color: BRONZE, corner_radius: radii[0] } };
  const elements = [];
  for (let i = 0; i < panels; i++)
    elements.push({ id: `panel_${i}`, node_type: "PanelContainer", style: "panel" });
  radii.slice(1).forEach((r, i) => {
    styles[`card_${i}`] = { bg_color: "#f6f3eb", corner_radius: r };
    elements.push({
      id: `card_${i}`,
      node_type: "PanelContainer",
      style: `card_${i}`,
      min_size: [300, 200],
    });
  });
  buttons.forEach((c, i) => {
    styles[`btn_${i}`] = { bg_color: c, corner_radius: 44 };
    elements.push({ id: `btn_${i}`, node_type: "Button", style: `btn_${i}`, min_size: [260, 88] });
  });
  for (const id of ids) elements.push({ id, node_type: "Label" });
  return { screen: "shop", viewport: { width: 720, height: 1280 }, styles, elements };
}

const pattern = (elements) => ({
  states: [
    { id: "loading", need: "required", elements },
    { id: "empty", need: "n/a", why: "static" },
    { id: "error", need: "n/a", why: "offline-safe" },
  ],
});

test("pills are a shape, not a scale step", () => {
  const r = radiusScale(spec({ radii: [20, 28] }));
  assert.deepEqual(r.nonPill, [20, 28]);
  assert.deepEqual(r.pill, [44]);
});

test("radius: 4 distinct non-pill radii pass, 5 fail, one-apart radii warn", () => {
  const ok = checkUiDone(spec({ radii: [8, 14, 20, 28] }), { pattern: pattern([]) });
  assert.equal(ok.status, "pass");
  const bad = checkUiDone(spec({ radii: [8, 14, 20, 28, 36] }), { pattern: pattern([]) });
  assert.equal(bad.status, "fail");
  assert.match(bad.findings.map((f) => f.msg).join("\n"), /5 corner radii/);
  const near = checkUiDone(spec({ radii: [20, 21] }), { pattern: pattern([]) });
  assert.equal(near.status, "pass");
  assert.deepEqual(
    near.findings.map((f) => [f.check, f.level]),
    [["radius", "warn"]],
  );
});

test("accent: one family beside the dominant passes, two fail", () => {
  assert.equal(accentFamilies(spec({ buttons: [GREEN] })).accents.length, 1);
  assert.equal(accentFamilies(spec({ buttons: [GREEN, BRONZE] })).accents.length, 1);
  const two = checkUiDone(spec({ buttons: [GREEN, BLUE] }), { pattern: pattern([]) });
  assert.equal(two.status, "fail");
  assert.match(two.findings.map((f) => f.msg).join("\n"), /2 accent hue families/);
});

test("hue families wrap around 0/360", () => {
  assert.deepEqual(hueFamilies([350, 5, 120]), [[350, 5], [120]]);
});

test("states: no pattern spec is unverifiable; a missing element fails; present passes", () => {
  assert.equal(checkUiDone(spec()).status, "unverifiable");
  const miss = checkUiDone(spec(), { pattern: pattern(["shop_spinner"]) });
  assert.equal(miss.status, "fail");
  assert.match(miss.findings[0].msg, /loading: element "shop_spinner"/);
  assert.equal(
    checkUiDone(spec({ ids: ["shop_spinner"] }), { pattern: pattern(["shop_spinner"]) }).status,
    "pass",
  );
});

test("CLI: finds the pattern spec by screen id; exits 0/1/2/3", () => {
  const root = makeTempDir("ui-done-");
  const s = join(root, "docs", "ui", "specs", "shop.json");
  const p = join(root, ".playdreams", "var", "jen", "ui-patterns", "shop.json");
  mkdirSync(dirname(s), { recursive: true });
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(s, JSON.stringify(spec({ ids: ["shop_spinner"] })));
  const quiet = { log: () => {} };
  assert.equal(main([s, "--project", root], quiet), 2);
  writeFileSync(p, JSON.stringify(pattern(["shop_spinner"])));
  assert.equal(main([s, "--project", root], quiet), 0);
  writeFileSync(p, JSON.stringify(pattern(["shop_error"])));
  assert.equal(main([s, "--project", root], quiet), 1);
  assert.equal(main([join(root, "none.json")], quiet), 3);
  assert.equal(main([], quiet), 2);
});
