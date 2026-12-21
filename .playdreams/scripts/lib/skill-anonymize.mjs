// skill-anonymize — a local skill's text with every project token replaced by a placeholder, for an
// owner-run nomination (lib/skill-nominate.mjs). Placeholders REPLACE tokens; they never cut them
// out and send the rest. The tokens are the leak inventory's (lesson-leak.mjs), matched with the
// same separator- and case-blind rule the leak check uses, longest first. The result is then run to
// a fixed point of the outbound path and secret scrub the sync applies, so the sha256 recorded at
// nomination is the sha256 of what arrives.
import { createHash } from "node:crypto";
import { MAX_NOMINATION_BYTES } from "../insights-schema.mjs";
import { findLeak, prep, tokenRe } from "../lesson-leak.mjs";
import { scrubString } from "./outbound-scrub.mjs";
import { LOCAL_PREFIX } from "./skills.mjs";
import { stripPaths } from "./telemetry-anonymize.mjs";

export { MAX_NOMINATION_BYTES };

export const PLACEHOLDERS = {
  project: "the game",
  feature: "<feature>",
  asset: "<asset>",
  gameDir: "<game-dir>/",
  research: "<research>",
};
const FALLBACK = "<project-content>";
const MAX_SCRUB_PASSES = 4;

/** `{ text, replaced: {kind: n} }` — every inventory token replaced, longest first. */
export function anonymizeSkill(text, tokens) {
  let out = prep(text);
  const replaced = {};
  const sorted = [...tokens].sort((a, b) => b.token.length - a.token.length);
  for (const t of sorted) {
    const re = tokenRe(t);
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    out = out.replace(g, () => {
      replaced[t.kind] = (replaced[t.kind] ?? 0) + 1;
      return PLACEHOLDERS[t.kind] ?? FALLBACK;
    });
  }
  for (let i = 0; i < MAX_SCRUB_PASSES; i++) {
    const next = scrubString(stripPaths(out), {});
    if (next === out) break;
    out = next;
  }
  return { text: out, replaced };
}

/** `local-<slug>` → `<slug>`; a slug that names project content becomes `nominated-<8 hex>`. */
export function nominatedName(localName, tokens, body = "") {
  const slug = String(localName).startsWith(LOCAL_PREFIX)
    ? String(localName).slice(LOCAL_PREFIX.length)
    : String(localName);
  if (slug && !findLeak(slug, tokens)) return slug;
  return `nominated-${createHash("sha256").update(body, "utf8").digest("hex").slice(0, 8)}`;
}
