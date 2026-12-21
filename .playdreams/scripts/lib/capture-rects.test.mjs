// The element-rects sidecar writers, with faked engine output: the Godot runner's view of the
// autoload's [SCREENSHOT-RECTS] line, the web DOM probe over a fake document, and the web sidecar
// (image-px scaling, colour parsing, compatibility with ui-node-rects.mjs's loader).
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { encodePng } from "../png-codec.mjs";
import { loadRects } from "../ui-node-rects.mjs";
import { parseRectsMarker } from "./capture-markers.mjs";
import {
  cssColorToHex,
  dumpWebRects,
  godotRectsStatus,
  rectsPathFor,
  webRectsDoc,
} from "./capture-rects.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { domTextProbe } from "./web-text-probe.mjs";

const dir = makeTempDir("capture-rects-");
after(() => rmSync(dir, { recursive: true, force: true }));

const png = (name, w, h) => {
  const p = join(dir, name);
  writeFileSync(p, encodePng({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) }));
  return p;
};

test("rectsPathFor: the sidecar sits beside the PNG under the same name", () => {
  assert.equal(rectsPathFor("Game/screenshots/home.png"), "Game/screenshots/home.rects.json");
  assert.equal(rectsPathFor("C:\\s\\a-2026.PNG"), "C:\\s\\a-2026.rects.json");
});

test("cssColorToHex: legacy and modern rgb syntax, alpha and inherited opacity", () => {
  assert.equal(cssColorToHex("rgb(255, 0, 16)"), "#ff0010ff");
  assert.equal(cssColorToHex("rgba(0, 0, 0, 0.5)"), "#00000080");
  assert.equal(cssColorToHex("rgb(10 20 30 / 50%)"), "#0a141e80");
  assert.equal(cssColorToHex("rgb(255, 255, 255)", 0.5), "#ffffff80");
  assert.equal(cssColorToHex("color(display-p3 1 0 0)"), null, "unparsed -> null, never a guess");
});

test("Godot: the runner reports the autoload's dump as present, failed or missing — never invented", () => {
  writeFileSync(join(dir, "home.rects.json"), "{}");
  const ok = parseRectsMarker(
    "[SCREENSHOT-RECTS] saved=home.rects.json label=home nodes=12\n[SCREENSHOT] saved=home.png",
  );
  assert.deepEqual(godotRectsStatus(ok, dir), {
    status: "present",
    path: join(dir, "home.rects.json"),
    nodes: 12,
  });
  const gone = godotRectsStatus({ rectsPath: "nope.rects.json", nodes: 1 }, dir);
  assert.equal(gone.status, "absent");
  const failed = parseRectsMarker("[SCREENSHOT-RECTS] error=open_failed_7 label=home");
  assert.deepEqual(failed, { rectsError: "open_failed_7" });
  assert.match(godotRectsStatus(failed, dir).why, /open_failed_7/);
  assert.match(godotRectsStatus({ status: "ok" }, dir).why, /predates the dump or is customised/);
});

const probe = {
  innerWidth: 390,
  innerHeight: 844,
  dpr: 3,
  canvases: 1,
  items: [
    {
      name: "score",
      path: "#score",
      tag: "div",
      text: "120",
      visible: true,
      rect: { x: 10, y: 20, w: 50, h: 18 },
      fontPx: 16,
      color: "rgb(255, 255, 255)",
      opacity: 1,
      strokePx: 1,
      strokeColor: "rgb(0, 0, 0)",
      shadow: "rgba(0, 0, 0, 0.5)",
    },
  ],
};

test("web: CSS px become image px per axis (DPR 3), and the doc loads through ui-node-rects", () => {
  const doc = webRectsDoc({ probe, image: { width: 1170, height: 2532 }, label: "home" });
  assert.deepEqual(doc.nodes[0].rect, { x: 30, y: 60, w: 150, h: 54 });
  assert.equal(doc.nodes[0].fontPx, 48);
  assert.equal(doc.nodes[0].textColor, "#ffffffff");
  assert.equal(doc.nodes[0].outlinePx, 3);
  assert.equal(doc.nodes[0].shadowColor, "#00000080");
  assert.equal(doc.canvasText, "not-dumped", "canvas-drawn text is declared unseen");
  const p = join(dir, "web.rects.json");
  writeFileSync(p, JSON.stringify(doc));
  assert.equal(loadRects(p).ok, true);
});

test("web: dumpWebRects writes the sidecar from the page, and a probe failure is reported absent", async () => {
  const pngPath = png("shot.png", 1170, 2532);
  const fakePage = { evaluate: async () => probe };
  const r = await dumpWebRects(fakePage, pngPath, "shot", () => {});
  assert.equal(r.status, "present");
  assert.equal(r.canvases, 1);
  assert.equal(JSON.parse(readFileSync(rectsPathFor(pngPath), "utf8")).image.w, 1170);
  const broken = {
    evaluate: async () => {
      throw new Error("page crashed");
    },
  };
  const a = await dumpWebRects(broken, pngPath, "shot", () => {});
  assert.deepEqual(a, { status: "absent", why: "DOM text probe failed: page crashed" });
});

test("web: domTextProbe over a fake DOM — own text only, tight range rect clipped, hidden marked", () => {
  const text = (t) => ({ nodeType: 3, textContent: t });
  const body = { tagName: "BODY", id: "", parentElement: null, childNodes: [], children: [] };
  const mk = (id, tag, t, style, rect) => {
    const el = {
      tagName: tag,
      id,
      parentElement: body,
      childNodes: t ? [text(t)] : [],
      style,
      rect,
    };
    body.children.push(el);
    return el;
  };
  const base = {
    visibility: "visible",
    display: "block",
    opacity: "1",
    fontSize: "20px",
    color: "rgb(1, 2, 3)",
    textShadow: "none",
    webkitTextStrokeWidth: "0px",
  };
  const els = [
    mk("title", "H1", "Play", base, { left: -5, top: 10, right: 100, bottom: 40 }),
    mk("wrap", "DIV", "   ", base, null),
    mk(
      "gone",
      "SPAN",
      "x",
      { ...base, visibility: "hidden" },
      { left: 0, top: 0, right: 5, bottom: 5 },
    ),
  ];
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    gcs: globalThis.getComputedStyle,
  };
  globalThis.window = { innerWidth: 390, innerHeight: 844, devicePixelRatio: 2 };
  globalThis.getComputedStyle = (el) => el.style ?? { display: "block", opacity: "1" };
  globalThis.document = {
    body: { ...body, querySelectorAll: () => els },
    querySelectorAll: () => [{}],
    createRange: () => {
      let start;
      return {
        setStartBefore: (n) => {
          start = n;
        },
        setEndAfter: () => {},
        getBoundingClientRect: () => els.find((e) => e.childNodes[0] === start).rect,
      };
    },
  };
  try {
    const out = domTextProbe();
    assert.equal(out.dpr, 2);
    assert.equal(out.canvases, 1);
    assert.deepEqual(
      out.items.map((i) => i.name),
      ["title", "gone"],
      "a blank text node is not text",
    );
    assert.deepEqual(out.items[0].rect, { x: 0, y: 10, w: 100, h: 30 }, "clipped to the viewport");
    assert.equal(out.items[0].path, "#title");
    assert.equal(out.items[1].visible, false);
  } finally {
    globalThis.window = saved.window;
    globalThis.document = saved.document;
    globalThis.getComputedStyle = saved.gcs;
  }
});
