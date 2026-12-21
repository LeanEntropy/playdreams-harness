import "./lib/script-run.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

// Jen's domain-specific PRESENT renderer for the decision companion.
//
// This is the ONLY file that knows about images. The generic core
// (decision-companion.mjs) must NOT import this; it consumes a round's events
// (as produced by readRounds) and renders an openable, self-contained HTML
// grid the user reviews. Zero external deps -- styling is inlined.
//
// A "round" here is an array of decision events for one round:
//   [{ optionId, payloadKind, payloadRef, verdict, comment, ... }, ...]

// Escape text for safe interpolation into HTML element bodies / attributes.
export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function badge(verdict) {
  const v = (verdict ?? "").trim();
  const label = v === "" ? "pending" : v;
  return `<span class="badge badge-${esc(v || "pending")}">${esc(label)}</span>`;
}

function tile(ev) {
  const ref = esc(ev.payloadRef);
  const media =
    ev.payloadKind === "image"
      ? `<img class="thumb" src="${ref}" alt="${esc(ev.optionId)}" />`
      : `<pre class="ref">${ref}</pre>`;
  const comment = ev.comment ? `<p class="comment">${esc(ev.comment)}</p>` : "";
  return `
      <figure class="tile">
        ${media}
        <figcaption>
          <span class="oid">${esc(ev.optionId)}</span>
          ${badge(ev.verdict)}
        </figcaption>
        ${comment}
      </figure>`;
}

// Build a self-contained HTML page for one round's options, write it to
// `outPath`, and RETURN outPath (an openable artifact for the user).
// `opts.title` overrides the page heading.
export function renderOptions(round, outPath, opts = {}) {
  const options = Array.isArray(round) ? round : [];
  const roundNo = options[0]?.round ?? "";
  const title = opts.title ?? `Decision round ${roundNo}`;
  const tiles = options.map(tile).join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<style>
  :root { color-scheme: dark light; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; background: #14151a; color: #e6e6e6; }
  h1 { font-size: 18px; margin: 0 0 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
  .tile { margin: 0; background: #1e2026; border: 1px solid #2c2f37; border-radius: 8px; padding: 12px; }
  .thumb { width: 100%; height: auto; display: block; border-radius: 4px; background: #0b0c0f; }
  .ref { width: 100%; box-sizing: border-box; overflow-x: auto; background: #0b0c0f; border-radius: 4px; padding: 8px; margin: 0; }
  figcaption { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
  .oid { font-weight: 600; }
  .comment { margin: 6px 0 0; color: #aab; font-size: 13px; }
  .badge { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; padding: 2px 8px; border-radius: 999px; border: 1px solid currentColor; }
  .badge-keep { color: #6ee7a8; }
  .badge-pick { color: #6ee7a8; }
  .badge-reject { color: #f08c8c; }
  .badge-modify { color: #f0d27a; }
  .badge-pending { color: #8a8f9a; }
</style>
</head>
<body>
  <h1>${esc(title)}</h1>
  <div class="grid">
${tiles}
  </div>
</body>
</html>
`;

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, html);
  return outPath;
}

// CLI smoke: `node .playdreams/scripts/render-options-html.mjs <events-path> <round> <out.html>`
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const [eventsPath, roundArg, outPath] = process.argv.slice(2);
  if (!eventsPath || !roundArg || !outPath) {
    console.log("usage: render-options-html.mjs <events-path> <round> <out.html>");
    process.exit(1);
  } else {
    import("./decision-companion.mjs").then(({ readRounds }) => {
      const rounds = readRounds(eventsPath);
      const written = renderOptions(rounds[roundArg] ?? [], outPath);
      console.log(written);
    });
  }
}
