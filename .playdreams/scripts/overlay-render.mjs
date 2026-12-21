// overlay-render — render a validated text-overlay payload to a transparent PNG in headless
// Chrome/Edge/Chromium over the DevTools protocol. One launch per overlay: load the page, wait for
// fonts, fit the text (overflow: shrink), screenshot with the page background forced to alpha 0.
// No browser => unverifiable with the install hint; there is no plain-text fallback.
// Ported from scenario-labs/skills skills/scenario-text-overlay/scripts/html_render.py (MIT, (c) 2026 Scenario).
import { unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { escapeHtml } from "./overlay-template.mjs";
import { decodePng } from "./png-codec.mjs";
import { launchPage, screenshot } from "./sprite-studio-cdp.mjs";
import { discoverBrowser, fontToDataUri, noBrowserHint } from "./store-image-baker.mjs";

export const MIN_SHRINK_SIZE = 4;
const RESET_CSS = "html, body { margin:0; padding:0; background: transparent; }";
const QUIET_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];
const FONTS_READY =
  "Promise.race([document.fonts.ready.then(() => 'ready'), new Promise((r) => setTimeout(() => r('timeout'), 15000))])";

export function assembleHtml(body, css) {
  const extra = css ? `\n${css}` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>${RESET_CSS}${extra}</style></head><body>${body}</body></html>`;
}

export function googleFontsUrl(family, weight, style) {
  const ital = style === "italic" ? 1 : 0;
  const fam = encodeURIComponent(family).replace(/%20/g, "+");
  return `https://fonts.googleapis.com/css2?family=${fam}:ital,wght@${ital},${weight}&display=block`;
}

export function fontSetup(d, readFont = fontToDataUri) {
  if (d.font_family) {
    const href = googleFontsUrl(d.font_family, d.font_weight, d.font_style);
    return { family: d.font_family, head: `<link rel="stylesheet" href="${href}">`, css: "" };
  }
  let src = d.font_url;
  if (d.font_path) {
    const f = readFont(d.font_path);
    if (!f) throw new Error(`cannot read font_path ${d.font_path}`);
    src = f.dataUri;
  }
  const face = `font-family: 'pd-overlay-font'; src: url('${src}'); font-weight: ${d.font_weight}; font-style: ${d.font_style}; font-display: block;`;
  return { family: "pd-overlay-font", head: "", css: `@font-face { ${face} }` };
}

export function textLayerHtml(d, text, font) {
  const b = d.bbox[0];
  const clip = d.overflow === "clip" ? ` height:${b.h}px; overflow:hidden;` : "";
  const style = [
    `font-family:'${font.family}'`,
    `font-weight:${d.font_weight}`,
    `font-style:${d.font_style}`,
    `font-size:${d.size}px`,
    `color:${d.color}`,
    `text-align:${d.align}`,
    `line-height:${d.line_height}`,
    `letter-spacing:${d.letter_spacing}px`,
    "white-space:pre-wrap",
    "overflow-wrap:break-word",
  ].join("; ");
  const box = `position:absolute; left:${b.x}px; top:${b.y}px; width:${b.w}px;${clip}`;
  const inner = `<div id="overlay-text" style="${style}">${escapeHtml(text)}</div>`;
  return assembleHtml(`${font.head}<div style="${box}">${inner}</div>`, font.css);
}

export function shrinkExpression(maxHeight, maxSize) {
  return `(() => { const el = document.getElementById("overlay-text"); const at = (px) => { el.style.fontSize = px + "px"; return el.getBoundingClientRect().height; }; let lo = ${MIN_SHRINK_SIZE}, hi = ${maxSize}, fit = -1; if (at(lo) <= ${maxHeight}) { fit = lo; while (lo < hi) { const mid = Math.floor((lo + hi + 1) / 2); if (at(mid) <= ${maxHeight}) { fit = mid; lo = mid; } else { hi = mid - 1; } } } el.style.fontSize = (fit > 0 ? fit : ${maxSize}) + "px"; return fit; })()`;
}

export function remoteUrls(html, allowedPrefixes = []) {
  const allowed = new Set(allowedPrefixes.map((p) => new URL(p).hostname.toLowerCase()));
  const out = new Set();
  for (const m of html.matchAll(/https?:\/\/[^\s"'<>)]+/gi)) {
    let url = null;
    try {
      url = new URL(m[0]);
    } catch {
      out.add(m[0]);
      continue;
    }
    const host = url.hostname.toLowerCase();
    const known =
      allowed.has(host) || QUIET_HOSTS.some((q) => host === q || host.endsWith(`.${q}`));
    if (!(url.protocol === "https:" && known)) out.add(m[0]);
  }
  return [...out];
}

async function waitLoaded(page, url, timeoutMs = 15000) {
  const expr = `document.readyState === "complete" && location.href === ${JSON.stringify(url)}`;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await page.evaluate(expr)) return true;
    await sleep(50);
  }
  return false;
}

function paintedPixels(png) {
  const img = decodePng(png);
  let ink = 0;
  for (let i = 3; i < img.data.length; i += 4) if (img.data[i] > 0) ink++;
  return { width: img.width, height: img.height, ink };
}

async function paint(page, { kind, data, htmlPath, deps }) {
  const { canvas_width: width, canvas_height: height } = data;
  const scale = kind === "rich" ? data.device_scale_factor : 1;
  const transparent = { color: { r: 0, g: 0, b: 0, a: 0 } };
  await page.send("Emulation.setDefaultBackgroundColorOverride", transparent);
  const metrics = { width, height, deviceScaleFactor: scale, mobile: false };
  await page.send("Emulation.setDeviceMetricsOverride", metrics);
  const url = pathToFileURL(htmlPath).href;
  await page.send("Page.navigate", { url });
  if (!(await waitLoaded(page, url)))
    return { ok: false, reason: "the overlay page did not finish loading in 15s" };
  await page.evaluate(FONTS_READY);
  if (kind === "text" && data.overflow === "shrink") {
    const b = data.bbox[0];
    const fit = await page.evaluate(shrinkExpression(b.h, data.size));
    if (fit < 0)
      return {
        ok: false,
        reason: `text cannot fit in bbox ${b.w}x${b.h} even at size ${MIN_SHRINK_SIZE}`,
      };
  }
  const png = await (deps.screenshot ?? screenshot)(page);
  const shot = paintedPixels(png);
  if (shot.ink === 0)
    return {
      ok: false,
      reason: "the render is fully transparent: the text or its font did not paint",
    };
  return { ok: true, png, ...shot };
}

export async function renderOverlay({ kind, data, text, deps = {} }) {
  const browser = (deps.discoverBrowser ?? discoverBrowser)();
  if (!browser) return { ok: false, unverifiable: true, reason: noBrowserHint() };
  const html =
    kind === "rich"
      ? assembleHtml(text, data.css)
      : textLayerHtml(data, text, fontSetup(data, deps.readFont));
  const warnings = remoteUrls(html, data.allowed_url_prefixes ?? []);
  const size = { browser, width: data.canvas_width, height: data.canvas_height };
  const launched = await (deps.launchPage ?? launchPage)(size);
  if (!launched.ok) return { ok: false, reason: launched.reason };
  const htmlPath = projectTempFile(`pd-overlay-${process.pid}-${Date.now()}.html`);
  try {
    writeFileSync(htmlPath, html, "utf8");
    const r = await paint(launched.page, { kind, data, htmlPath, deps });
    return r.ok ? { ...r, warnings } : r;
  } finally {
    launched.page.close();
    try {
      unlinkSync(htmlPath);
    } catch {
      /* already gone */
    }
  }
}
