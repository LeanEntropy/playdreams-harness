// The Settings 3D viewer row (settings-viewer.js): ready says so with no button; every other
// state shows its status line and Download now (disabled while a download runs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderViewerSection } from "./settings-viewer.js";

test("ready shows the size and no button; needs-fetch and offline offer Download now", () => {
  const ready = renderViewerSection({ state: "ready", total: 2.5 * 1024 * 1024 });
  assert.match(ready, /downloaded on this machine \(2\.5 MB\)/);
  assert.doesNotMatch(ready, /st-viewer-fetch/);
  assert.match(
    renderViewerSection({ state: "needs-fetch", total: 1024 * 1024 }),
    /fetched on first use.*Download now/,
  );
  assert.match(renderViewerSection({ state: "offline", total: 1 }), /Needs internet once/);
  assert.match(
    renderViewerSection({ state: "fetching", done: 0, total: 1 }, true),
    /disabled>Download now/,
  );
  assert.match(renderViewerSection({ state: "failed", reason: "<b>x</b>" }), /&lt;b&gt;x/);
  assert.match(
    renderViewerSection({ state: "ready", total: 1 }, false, true),
    /id="st-viewer-auto" data-local="viewer-auto" checked/,
  );
  assert.doesNotMatch(renderViewerSection({ state: "ready", total: 1 }), / checked>/);
});
