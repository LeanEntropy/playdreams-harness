// Apache 2.0 §4 for the ported Gemini Cookbook code: every ported file names the pinned upstream and
// carries a change notice; the verbatim licence ships in LICENSES/ (installed via the manifest) and
// NOTICE credits it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "./paths.mjs";

const PIN = "c065aec9cf13abd603b2208d3f3f2ed590446c3e";
const read = (rel) => readFileSync(join(HARNESS_ROOT, rel), "utf8");

test("each ported file carries the pinned source, the licence and a change notice", () => {
  for (const f of ["perception-prompts.mjs", "perception-decode.mjs", "perception-depth.mjs"]) {
    const head = read(`.playdreams/scripts/${f}`).split("\n").slice(0, 14).join("\n");
    assert.match(head, new RegExp(PIN), `${f}: pinned commit`);
    assert.match(head, /Apache/, `${f}: licence`);
    assert.match(head, /Modified by PlayDreams, 2026/, `${f}: change notice`);
  }
});

test("the licence text ships and NOTICE credits it", () => {
  const lic = read("LICENSES/google-gemini-cookbook.txt");
  assert.match(lic, new RegExp(PIN));
  assert.match(lic, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(lic, /END OF TERMS AND CONDITIONS/);
  const notice = read("NOTICE");
  assert.match(notice, /Gemini Cookbook/);
  assert.match(notice, /LICENSES\/google-gemini-cookbook\.txt/);
  const manifest = JSON.parse(read(".playdreams/template-manifest.json"));
  assert.ok(JSON.stringify(manifest).includes('"LICENSES/"'), "LICENSES/ installs");
});
