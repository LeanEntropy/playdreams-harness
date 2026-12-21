import "../lib/script-run.mjs";
// Auto flags + contact sheet + side-by-side sheet for a sampler run.
//   node sheet.mjs --config postcard.config.json --run <label>
// Image post-processing only (decode, measure, compose): it uses a headless browser for canvas work and
// never renders the game, so it makes no GPU or perf claim.
import fs from "node:fs";
import path from "node:path";
import { isEntrypoint } from "../entrypoint.mjs";
import { loadChromium } from "../realgpu-perf/lib/launch.mjs";
import { loadConfig } from "./lib/capture.mjs";
import { combineFlags, farStipple, flatShare, frameFlags } from "./lib/flags.mjs";

// The CLI runs only as the process entry: an import (the post-update smoke-import gate) runs nothing.
async function main() {
  const A = {};
  for (let i = 2; i < process.argv.length; i++)
    if (process.argv[i].startsWith("--")) A[process.argv[i].slice(2)] = process.argv[i + 1];
  if (!A.config || !A.run) {
    console.error("usage: node sheet.mjs --config postcard.config.json --run <label>");
    process.exit(2);
  }
  const cfg = loadConfig(A.config);
  const runDir = path.join(cfg.outDir, A.run);
  const records = fs
    .readdirSync(path.join(runDir, "records"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(runDir, "records", f), "utf8")));
  records.sort((a, b) => (a.set === b.set ? a.seed - b.seed : a.set < b.set ? -1 : 1));
  const dataUrl = (p) =>
    `data:image/${p.endsWith(".png") ? "png" : "jpeg"};base64,${fs.readFileSync(p).toString("base64")}`;
  const refFor = (r) => {
    const ref = cfg.references?.byStratum?.[r.stratum] ?? cfg.references?.default ?? null;
    return ref ? path.resolve(cfg.configDir, ref) : null;
  };

  const { chromium } = await loadChromium(cfg.projectDir);
  const browser = await chromium.launch({ headless: true, channel: cfg.sheetChannel ?? "chrome" });
  try {
    const page = await browser.newPage();
    await page.setContent("<html><body></body></html>");
    await page.addScriptTag({
      content: `window.flatShare=${flatShare};window.farStipple=${farStipple};window.frameFlags=${frameFlags};`,
    });
    const flags = {};
    const tiles = [];
    for (const r of records) {
      const pixel = await page.evaluate(
        async ({ src, fcfg }) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const c = document.createElement("canvas");
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext("2d", { willReadFrequently: true });
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, c.width, c.height);
          return { w: c.width, h: c.height, ...window.frameFlags(d.data, c.width, c.height, fcfg) };
        },
        { src: dataUrl(path.join(runDir, r.image)), fcfg: cfg.flags },
      );
      const comb = combineFlags(pixel, r.probes);
      flags[r.id] = { set: r.set, stratum: r.stratum, ...pixel, probes: r.probes, ...comb };
      if (comb.flagged) console.log(`FLAG ${r.id} (${r.stratum}): ${comb.reasons.join(", ")}`);
      tiles.push({
        id: r.id,
        label: `${r.id}  ${r.set}  ${r.stratum}  ${r.hour == null ? "" : `${r.hour.toFixed(1)} h`}`,
        src: dataUrl(path.join(runDir, r.image)),
        ref: refFor(r) && fs.existsSync(refFor(r)) ? dataUrl(refFor(r)) : null,
        flagged: comb.flagged,
        reasons: comb.reasons,
        stipple: pixel.stipple,
        w: pixel.w,
      });
    }
    fs.writeFileSync(path.join(runDir, "flags.json"), JSON.stringify(flags, null, 2));
    const compose = async (mode) =>
      page.evaluate(
        async ({ tiles, mode }) => {
          const TW = 480,
            TH = 270,
            LH = 24,
            cols = mode === "pairs" ? 2 : 3;
          const rows = mode === "pairs" ? tiles.length : Math.ceil(tiles.length / cols);
          const c = document.createElement("canvas");
          c.width = cols * TW;
          c.height = Math.max(1, rows) * (TH + LH);
          const g = c.getContext("2d");
          g.fillStyle = "#171d25";
          g.fillRect(0, 0, c.width, c.height);
          g.font = "14px sans-serif";
          const load = async (src) => {
            const i = new Image();
            i.src = src;
            await i.decode();
            return i;
          };
          const fit = (img, x, y) => {
            const s = Math.min(TW / img.naturalWidth, TH / img.naturalHeight);
            const w = img.naturalWidth * s,
              h = img.naturalHeight * s;
            g.drawImage(img, x + (TW - w) / 2, y + (TH - h) / 2, w, h);
            return s;
          };
          for (let k = 0; k < tiles.length; k++) {
            const t = tiles[k];
            const x = mode === "pairs" ? 0 : (k % cols) * TW;
            const y = (mode === "pairs" ? k : Math.floor(k / cols)) * (TH + LH);
            const s = fit(await load(t.src), x, y);
            if (t.flagged) {
              g.strokeStyle = "orange";
              g.lineWidth = 4;
              g.strokeRect(x + 2, y + 2, TW - 4, TH - 4);
              g.strokeStyle = "#ff5555";
              g.lineWidth = 2;
              for (const b of t.stipple)
                g.strokeRect(x + b[0] * s, y + b[1] * s, (b[2] - b[0]) * s, (b[3] - b[1]) * s);
            }
            g.fillStyle = t.flagged ? "orange" : "white";
            g.fillText(
              t.label + (t.flagged ? `  FLAG: ${t.reasons.join(", ")}` : ""),
              x + 6,
              y + TH + 17,
            );
            if (mode === "pairs") {
              if (t.ref) fit(await load(t.ref), TW, y);
              g.fillStyle = "white";
              g.fillText(t.ref ? "reference" : "(no reference configured)", TW + 6, y + TH + 17);
            }
          }
          return c.toDataURL("image/jpeg", 0.92).split(",")[1];
        },
        { tiles: mode === "pairs" ? tiles.filter((t) => t.ref) : tiles, mode },
      );
    fs.writeFileSync(
      path.join(runDir, "contact.jpg"),
      Buffer.from(await compose("grid"), "base64"),
    );
    if (tiles.some((t) => t.ref))
      fs.writeFileSync(
        path.join(runDir, "pairs.jpg"),
        Buffer.from(await compose("pairs"), "base64"),
      );
    const flagged = Object.values(flags).filter((f) => f.flagged).length;
    console.log(
      `${records.length} frames, ${flagged} auto-flagged -> ${path.join(runDir, "contact.jpg")}${tiles.some((t) => t.ref) ? " and pairs.jpg" : ""}`,
    );
  } finally {
    await browser.close();
  }
}

if (isEntrypoint(import.meta.url)) await main();
