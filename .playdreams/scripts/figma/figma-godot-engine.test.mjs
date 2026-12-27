// Loads an exported scene in a real headless Godot and compares every on-screen rectangle with
// Figma's own bounding box. Skipped when no Godot is installed (GODOT_BIN or PATH);
// a GODOT_BIN that names no engine fails.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { liveGodot } from "../lib/godot-live-testkit.mjs";
import { GODOT } from "./figma-export-godot.mjs";
import { sanitizeNodeName } from "./figma-sanitize.mjs";
import { DUMP_SCRIPT, FRAME, FRAME_LINK, fakeFigma, tempProject } from "./figma-testkit.mjs";
import { exportScreen, readScreen } from "./figma-workflow.mjs";

const { bin, skip } = liveGodot({ optIn: false });

test("Godot places every layer where Figma does", { skip }, async () => {
  const root = tempProject();
  const { fetch } = fakeFigma();
  await readScreen(FRAME_LINK, { screen: "main_menu" }, { root, fetch, env: {} });
  const { plan } = await exportScreen("main_menu", {}, GODOT, { root, fetch, env: {} });
  writeFileSync(join(root, "project.godot"), "config_version=5\n");
  const run = (...args) =>
    execFileSync(bin, ["--headless", "--path", root, ...args], {
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true,
    });
  run("--import");
  const out = run("--script", DUMP_SCRIPT, "--", "main_menu", "1080", "1920");
  assert.doesNotMatch(out, /ERROR/);
  const rects = JSON.parse(/^RECTS (.*)$/m.exec(out)[1]);

  const pictures = new Set(plan.nodes.filter((n) => n.picture).map((n) => n.id));
  const origin = FRAME.absoluteBoundingBox;
  let compared = 0;
  const check = (node) => {
    if (pictures.has(node.id)) return; // placed by its drawn bounds, and its layers are merged
    const at = rects.findIndex(
      ([name]) => name.replace(/^(Chip)_\d+$/, "$1") === sanitizeNodeName(node.name),
    );
    if (node !== FRAME && node.type !== "TEXT") {
      const { x, y, width, height } = node.absoluteBoundingBox;
      const [[, ...got]] = rects.splice(at, 1);
      const want = [x - origin.x, y - origin.y, width, height];
      const close = want.every((v, i) => Math.abs(v - got[i]) <= 1);
      assert.ok(close, `${node.name}: Godot ${got}, Figma ${want}`);
      compared += 1;
    }
    for (const child of node.children ?? []) check(child);
  };
  check(FRAME);
  assert.ok(compared >= 20, `${compared} compared`);
});
