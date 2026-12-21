// Marketing-label / band baker — composite a bold, screen-wide marketing caption band onto a
// captured store screenshot, dependency-free. The mechanism (proven, zero-dep): render an HTML page
// (real @font-face fonts + CSS gradient text + a screen-wide contrasting band) and screenshot it with
// a DISCOVERED headless-chromium binary (`--headless --screenshot`), then let marketing-shots.mjs
// normalize/place the result. No sharp/jimp/ImageMagick, no npm deps — Chrome does the compositing.
//
// The band is MARKETING ART that CONTRASTS with the game (a bold band colour + typically gold gradient
// text), NOT the game's own palette. Every colour/text/edge input is a parameter with a bold default;
// nothing about a specific game is baked in here.
//
// Browser discovery mirrors the web-lane runners' posture (find a real chromium the way
// run-web-capture.mjs reaches Playwright's chromium): env override → per-OS Chrome/Edge/Chromium
// install → Playwright's downloaded chromium / chrome-headless-shell cache → a PATH name. If none is
// found the caller surfaces a clear, actionable install hint (never a silent no-op).
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { captionLines, computeBandHeight } from "./marketing-band.mjs";

// ---- band styling (bold defaults; every field is overridable per-call) -------
// A bold, high-contrast band with gold gradient text — deliberately NOT any game's palette.
export const BAND_DEFAULTS = {
  color: "#C1121F", // band fill (contrasting)
  color2: "#7A0B15", // optional second gradient stop for the band
  textColor: "#FFE7A3", // caption gradient stop 1 (gold)
  textColor2: "#F5B301", // caption gradient stop 2 (deeper gold)
  position: "bottom", // "top" | "bottom"
  wave: false, // decorative wavy inner edge on the band
  heightPct: 0.2, // band height as a fraction of the screenshot height (heightPx overrides)
  stroke: null, // caption outline colour (#hex); strokeWidth px, auto from font size when null
  fontFamily: '"Arial Black","Archivo Black",Impact,"Franklin Gothic Heavy",system-ui,sans-serif',
  fontDataUri: null, // when set, embedded as a real @font-face (see resolveFontFace)
  fontMime: "font/ttf",
};

// Two bold, contrasting SAMPLE presets — the human bakes A + B first, approves one, THEN the set.
export const SAMPLE_PRESETS = {
  A: {
    color: "#C1121F",
    color2: "#7A0B15",
    textColor: "#FFE7A3",
    textColor2: "#F5B301",
    wave: false,
  },
  B: {
    color: "#3A0CA3",
    color2: "#7209B7",
    textColor: "#FFF3C4",
    textColor2: "#FFC300",
    wave: true,
  },
};

function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

function gradientOrSolid(a, b, angle = "135deg") {
  return b ? `linear-gradient(${angle}, ${a}, ${b})` : a;
}

function resolveFontFace(band) {
  if (!band.fontDataUri) return { css: "", family: band.fontFamily };
  const fam = "BakerBrand";
  const css = `@font-face{font-family:'${fam}';src:url(${band.fontDataUri}) format('${band.fontMime.includes("woff2") ? "woff2" : band.fontMime.includes("woff") ? "woff" : "truetype"}');font-weight:900;font-display:block;}`;
  return { css, family: `'${fam}',${band.fontFamily}` };
}

// Build the self-contained HTML: the screenshot as a full-bleed background at exact WxH, the band as a
// screen-wide overlay pinned top or bottom, and the caption as bold gradient (clip-text) type.
export function buildBandHtml({ imageDataUri, width, height, text, band = {} }) {
  const b = { ...BAND_DEFAULTS, ...band };
  const bandH = computeBandHeight(height, b);
  const lines = captionLines(text);
  const fontSize = b.fontSize || Math.round(bandH * Math.min(0.4, 0.8 / (lines.length * 1.04)));
  const strokeW = b.strokeWidth ?? Math.max(1, Math.round(fontSize * 0.05));
  const stroke = b.stroke
    ? `-webkit-text-stroke:${strokeW}px ${b.stroke};paint-order:stroke fill;`
    : "";
  const pad = Math.round(width * 0.05);
  const ls = Math.max(1, Math.round(fontSize * 0.02));
  const edge = b.position === "top" ? "top:0;" : "bottom:0;";
  const bandBg = gradientOrSolid(b.color, b.color2);
  const textBg = gradientOrSolid(b.textColor, b.textColor2, "180deg");
  const { css: fontFace, family } = resolveFontFace(b);
  const waveH = Math.round(height * 0.045);
  const wave = b.wave
    ? `<svg class="wave" viewBox="0 0 1200 60" preserveAspectRatio="none"><path d="M0,34 C180,64 380,4 600,30 C840,60 1040,2 1200,32 L1200,60 L0,60 Z" fill="${esc(b.color)}"/></svg>`
    : "";
  const wavePos =
    b.position === "top" ? `bottom:-${waveH}px;transform:rotate(180deg);` : `top:-${waveH}px;`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${width}px;height:${height}px;overflow:hidden;background:#000}
.stage{position:relative;width:${width}px;height:${height}px;background:#000 center/cover no-repeat url("${imageDataUri}")}
.band{position:absolute;left:0;right:0;${edge}height:${bandH}px;display:flex;align-items:center;justify-content:center;background:${bandBg};box-shadow:0 0 ${Math.round(height * 0.02)}px rgba(0,0,0,.5)}
.wave{position:absolute;left:0;right:0;width:100%;height:${waveH}px;${wavePos}display:block}
.caption{font-family:${family};font-weight:900;font-size:${fontSize}px;line-height:1.04;text-align:center;text-transform:uppercase;letter-spacing:${ls}px;padding:0 ${pad}px;background:${textBg};-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:transparent;${stroke}filter:drop-shadow(0 ${Math.round(fontSize * 0.06)}px ${Math.round(fontSize * 0.09)}px rgba(0,0,0,.6))}
${fontFace}</style></head><body><div class="stage"><div class="band">${wave}<span class="caption">${lines.map(esc).join("<br>")}</span></div></div></body></html>`;
}

// ---- headless-browser discovery (cross-platform, injectable for tests) -------
// Fixed, absolute candidate paths per OS (pure). PATH names + the Playwright cache scan are resolved
// by discoverBrowser (which needs fs/spawn). Env overrides come first so a box can pin an exact binary
// in the single root .env (HARNESS_CHROME_BIN, or the common CHROME_BIN / PUPPETEER_EXECUTABLE_PATH).
export function browserCandidates(env = process.env, platform = process.platform) {
  const c = [];
  for (const k of ["HARNESS_CHROME_BIN", "CHROME_BIN", "PUPPETEER_EXECUTABLE_PATH", "BROWSER_BIN"])
    if (env[k]) c.push(env[k]);
  if (platform === "win32") {
    const pf = env.ProgramFiles || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const lad =
      env.LOCALAPPDATA || (env.USERPROFILE && path.join(env.USERPROFILE, "AppData", "Local"));
    for (const base of [pf, pf86, lad].filter(Boolean)) {
      c.push(path.join(base, "Google\\Chrome\\Application\\chrome.exe"));
      c.push(path.join(base, "Chromium\\Application\\chrome.exe"));
      c.push(path.join(base, "Microsoft\\Edge\\Application\\msedge.exe"));
    }
  } else if (platform === "darwin") {
    c.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    c.push("/Applications/Chromium.app/Contents/MacOS/Chromium");
    c.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
  } else {
    c.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
    );
  }
  return c;
}

// The per-OS Playwright download cache root (chromium-<rev>/ and chrome-headless-shell-<rev>/ live here).
export function playwrightCacheDir(env = process.env, platform = process.platform) {
  if (platform === "win32")
    return env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, "ms-playwright") : null;
  if (platform === "darwin")
    return env.HOME ? path.join(env.HOME, "Library", "Caches", "ms-playwright") : null;
  return env.HOME ? path.join(env.HOME, ".cache", "ms-playwright") : null;
}

// Scan a Playwright cache dir for a usable chromium / chrome-headless-shell binary (newest rev first).
function scanPlaywrightCache(dir, platform, existsFn, readdirFn) {
  if (!dir || !existsFn(dir)) return null;
  let entries;
  try {
    entries = readdirFn(dir);
  } catch {
    return null;
  }
  const rel =
    platform === "win32"
      ? { chromium: "chrome-win\\chrome.exe", shell: "chrome-win\\chrome-headless-shell.exe" }
      : platform === "darwin"
        ? {
            chromium: "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
            shell: "chrome-headless-shell-mac/chrome-headless-shell",
          }
        : {
            chromium: "chrome-linux/chrome",
            shell: "chrome-headless-shell-linux/chrome-headless-shell",
          };
  const shells = entries
    .filter((e) => e.startsWith("chrome-headless-shell-"))
    .sort()
    .reverse();
  const chromiums = entries
    .filter((e) => e.startsWith("chromium-"))
    .sort()
    .reverse();
  for (const e of shells) {
    const p = path.join(dir, e, rel.shell);
    if (existsFn(p)) return { path: p, kind: "chrome-headless-shell" };
  }
  for (const e of chromiums) {
    const p = path.join(dir, e, rel.chromium);
    if (existsFn(p)) return { path: p, kind: "playwright-chromium" };
  }
  return null;
}

function kindForPath(p) {
  const base = path.basename(p).toLowerCase();
  if (base.includes("chrome-headless-shell")) return "chrome-headless-shell";
  if (base.includes("msedge") || base.includes("edge")) return "edge";
  if (base.includes("chromium")) return "chromium";
  return "chrome";
}

// Resolve a real headless-chromium binary or null. Deps injectable for tests.
export function discoverBrowser({
  env = process.env,
  platform = process.platform,
  existsFn = existsSync,
  readdirFn = readdirSync,
  which = defaultWhich,
} = {}) {
  for (const cand of browserCandidates(env, platform)) {
    if (existsFn(cand)) return { path: cand, kind: kindForPath(cand) };
  }
  const pw = scanPlaywrightCache(playwrightCacheDir(env, platform), platform, existsFn, readdirFn);
  if (pw) return pw;
  // Last resort: a browser on PATH.
  for (const name of [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "chrome",
  ]) {
    const resolved = which(name, env, platform);
    if (resolved) return { path: resolved, kind: kindForPath(resolved) };
  }
  return null;
}

function defaultWhich(name, _env = process.env, platform = process.platform) {
  const cmd = platform === "win32" ? "where" : "which";
  const r = spawnSync(cmd, [name], { encoding: "utf8" });
  if (r.status !== 0) return null;
  const first = (r.stdout || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return first && existsSync(first) ? first : null;
}

// The actionable "no browser" message the CLI surfaces (mirrors run-web-capture's clear failure).
export function noBrowserHint() {
  return (
    "no headless Chrome/Chromium/Edge found. Install Google Chrome or Microsoft Edge, or run " +
    "`npx playwright install chromium` (its downloaded chromium is auto-discovered), or set " +
    "HARNESS_CHROME_BIN=<path-to-chrome> in the root .env."
  );
}

// ---- render an HTML string to a PNG via the discovered binary ----------------
export function chromeArgs({ browser, htmlUrl, outPath, width, height }) {
  const args = [];
  // chrome-headless-shell is inherently headless; classic chrome/edge want the modern headless mode.
  if (browser.kind !== "chrome-headless-shell") args.push("--headless=new");
  args.push(
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--disable-lcd-text",
    `--window-size=${width},${height}`,
    `--screenshot=${outPath}`,
    htmlUrl,
  );
  return args;
}

// Write the HTML to a temp file, screenshot it, and return { ok, outPath, error }. Deterministic size:
// window-size == WxH and device-scale-factor 1 give a 1:1 PNG (verified by the caller via pngInfo).
export function renderHtmlToPng({
  browser,
  html,
  width,
  height,
  outPath,
  spawn = spawnSync,
  timeoutMs = 60000,
}) {
  mkdirSync(path.dirname(outPath), { recursive: true });
  const htmlPath = projectTempFile(
    `store-band-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.html`,
  );
  writeFileSync(htmlPath, html, "utf8");
  try {
    const args = chromeArgs({
      browser,
      htmlUrl: pathToFileURL(htmlPath).href,
      outPath,
      width,
      height,
    });
    const r = spawn(browser.path, args, { encoding: "utf8", timeout: timeoutMs });
    if (!existsSync(outPath)) {
      const detail = (r.stderr || r.stdout || "").trim().split(/\r?\n/).slice(-3).join(" | ");
      return {
        ok: false,
        outPath,
        error: `headless ${browser.kind} produced no screenshot${detail ? ` (${detail})` : ""}`,
      };
    }
    return { ok: true, outPath };
  } finally {
    try {
      unlinkSync(htmlPath);
    } catch {
      /* best effort */
    }
  }
}

// The MIME for an embedded font, by extension (for the real @font-face path).
export function fontMimeForExt(p) {
  const ext = (String(p).match(/\.[^.]+$/)?.[0] || "").toLowerCase();
  return (
    { ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf" }[ext] ||
    "font/ttf"
  );
}

// Read a font file into a data: URI (real @font-face embedding). Returns null on any read error.
export function fontToDataUri(fontPath) {
  try {
    const mime = fontMimeForExt(fontPath);
    return { dataUri: `data:${mime};base64,${readFileSync(fontPath).toString("base64")}`, mime };
  } catch {
    return null;
  }
}

// Bake one band onto one screenshot: src PNG -> data URI -> HTML -> headless screenshot at the SOURCE
// dimensions (never rescaled). pngInfoFn (from store-spec.mjs) verifies the source dims. Returns
// { ok, outPath, width, height, error }.
export function bakeBandOnto({
  srcPng,
  outPng,
  text,
  band,
  browser,
  pngInfoFn,
  spawn = spawnSync,
}) {
  if (!existsSync(srcPng))
    return { ok: false, outPath: outPng, error: `source missing: ${srcPng}` };
  const buf = readFileSync(srcPng);
  const info = pngInfoFn(buf);
  if (!info) return { ok: false, outPath: outPng, error: `not a PNG: ${srcPng}` };
  const { width, height } = info;
  const imageDataUri = `data:image/png;base64,${buf.toString("base64")}`;
  const html = buildBandHtml({ imageDataUri, width, height, text, band });
  const r = renderHtmlToPng({ browser, html, width, height, outPath: outPng, spawn });
  if (!r.ok) return { ...r, width, height };
  const outInfo = pngInfoFn(readFileSync(outPng));
  if (!outInfo || outInfo.width !== width || outInfo.height !== height) {
    return {
      ok: false,
      outPath: outPng,
      width,
      height,
      error: `baked size ${outInfo ? `${outInfo.width}x${outInfo.height}` : "unreadable"} != source ${width}x${height}`,
    };
  }
  return { ok: true, outPath: outPng, width, height };
}
