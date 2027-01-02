#!/usr/bin/env node
// text-overlay — render a JSON overlay payload (strict Mustache variables; plain or rich HTML/CSS
// text) to a transparent PNG with letter-perfect glyphs, and embed the payload in the PNG so the
// render reproduces from the file alone. For text an image model must never paint: store cards,
// CTA and price cards, localized or legal lines, UI text over art.
//   node .playdreams/scripts/text-overlay.mjs --payload card.json --out card.png
//   node .playdreams/scripts/text-overlay.mjs --read card.png
// Ported from scenario-labs/skills skills/scenario-text-overlay/scripts/overlay.py (MIT, (c) 2026 Scenario).
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { validatePayload } from "./overlay-payload.mjs";
import { renderOverlay } from "./overlay-render.mjs";
import { renderStrict, variablesToObject } from "./overlay-template.mjs";
import { embedTextChunk, readTextChunks } from "./png-text-chunk.mjs";
import { absent, EXIT, report, unverifiable, verdict } from "./verdict.mjs";

export const TOOL = "text-overlay";
export const PAYLOAD_KEYWORD = "playdreams-text-overlay:payload";
const UNIT = "overlay(s)";

function prepare(payload, baseDir) {
  const { kind, data } = validatePayload(payload);
  if (data.font_path && !isAbsolute(data.font_path))
    data.font_path = resolve(baseDir, data.font_path);
  const template = kind === "rich" ? data.html_template : data.text_template;
  const vars = variablesToObject(data.variables);
  return { kind, data, text: renderStrict(template, vars, { escape: kind === "rich" }) };
}

export async function runOverlay({ payload, out, baseDir = ".", deps = {} }) {
  let prepared = null;
  try {
    prepared = prepare(payload, baseDir);
  } catch (e) {
    return { v: verdict({ status: "fail", unit: UNIT, reason: `invalid payload: ${e.message}` }) };
  }
  const r = await renderOverlay({ ...prepared, deps });
  if (r.unverifiable) return { v: unverifiable(r.reason, { unit: UNIT }) };
  if (!r.ok) return { v: verdict({ status: "fail", unit: UNIT, reason: r.reason }) };
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, embedTextChunk(r.png, PAYLOAD_KEYWORD, payload));
  const detail = `${out} (${r.width}x${r.height}, ${r.ink} painted px)`;
  const v = verdict({ status: "pass", checked: 1, of: 1, unit: UNIT, detail });
  return { v, warnings: r.warnings };
}

function readPayload(pngPath) {
  const chunks = readTextChunks(readFileSync(pngPath));
  const chunk = chunks.find((c) => c.keyword === PAYLOAD_KEYWORD);
  if (!chunk) return report(TOOL, absent(`${pngPath} carries no ${PAYLOAD_KEYWORD} chunk`));
  console.log(JSON.stringify(JSON.parse(chunk.text), null, 2));
  return EXIT.pass;
}

async function main(argv) {
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  if (flag("--read")) return readPayload(flag("--read"));
  const payloadPath = flag("--payload");
  const out = flag("--out");
  if (!payloadPath || !out) {
    console.error(
      "usage: text-overlay.mjs --payload <file.json> --out <file.png> | --read <file.png>",
    );
    return report(
      TOOL,
      verdict({ status: "fail", unit: UNIT, reason: "missing --payload or --out" }),
    );
  }
  let payload = null;
  try {
    payload = JSON.parse(readFileSync(payloadPath, "utf8"));
  } catch (e) {
    return report(TOOL, absent(`cannot read payload ${payloadPath}: ${e.message}`));
  }
  const baseDir = dirname(resolve(payloadPath));
  const { v, warnings = [] } = await runOverlay({ payload, out, baseDir });
  for (const w of warnings)
    console.error(`[${TOOL}] warning: the page references ${w}; inline it as a data: URI`);
  return report(TOOL, v);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  main(process.argv.slice(2)).then((code) => process.exit(code));
