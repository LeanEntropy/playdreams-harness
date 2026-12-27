// Plays a finished build in a real browser from a subfolder, without rebuilding it. The passes are the
// prototype smoke's own (web-smoke-passes.mjs); this adds the exact folder and a check that the
// canvas itself, with everything drawn over it hidden, is not blank.
import { pixelVerdict } from "../pixel-verdict.mjs";
import { decodePng } from "../png-codec.mjs";
import { launchGameTestPage, loadPlaywright } from "../web-run-util.mjs";
import { runDesktopPass, runMobilePass } from "../web-smoke-passes.mjs";
import { serveFolder } from "./js-release-serve.mjs";

const ONLY_CANVAS = "body *:not(canvas):not(:has(canvas)) { visibility: hidden !important }";

async function canvasPass(playwright, url) {
  const gp = await launchGameTestPage({ playwright, url });
  try {
    if (gp.hasGameTest) await gp.advanceTime(500);
    const canvas = gp.page.locator("canvas").first();
    if (!(await canvas.count())) return { ok: false, reason: "the page has no canvas" };
    await gp.page.addStyleTag({ content: ONLY_CANVAS });
    const v = pixelVerdict(decodePng(await canvas.screenshot({ type: "png" })).data);
    return v.ok ? { ok: true } : { ok: false, reason: `the canvas is blank (${v.reason})` };
  } finally {
    await gp.close();
  }
}

const why = (r) =>
  r.reason ??
  [
    r.hasGameTest === false && "window.__GAME_TEST__ never appeared",
    r.progressed === false && "the game did not advance",
    ...[...(r.consoleErrors ?? []), ...(r.pageErrors ?? []), ...(r.gameErrors ?? [])].map(String),
  ]
    .filter(Boolean)
    .join("; ");

/** → { passes: [{ name, ok, why }], url, missing }. `base` is release.json's web.base. */
export async function smokeSite({ site, id, base, playwrightDir }) {
  const playwright = loadPlaywright(playwrightDir);
  const server = await serveFolder({ dir: site, base: base === "./" ? `/play/${id}/` : base });
  try {
    const passes = [];
    for (const [name, run] of [
      ["desktop", runDesktopPass],
      ["mobile", runMobilePass],
      ["canvas", canvasPass],
    ]) {
      const r = await run(playwright, server.url);
      passes.push({ name, ok: r.ok, why: r.ok ? "" : why(r) });
    }
    return { passes, url: new URL(server.url).pathname };
  } finally {
    await server.close();
  }
}
