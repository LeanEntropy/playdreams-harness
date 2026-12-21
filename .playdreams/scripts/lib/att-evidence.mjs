// The ATT-prompt EYEWITNESS record: where it lives and how the preflight reads it.
//
// A game that declares tracking (`privacy/tracking_enabled=true`) gets looked at by App Review for an
// App Tracking Transparency prompt, and is rejected when none appears. Whether it appears is decided
// on a device, once per install, by a native call — nothing in a repository can see it. The one
// artefact that can carry the answer is a record a PERSON wrote after watching it happen
// (`att-attest.mjs` writes it and refuses inference). This module only reads it.
//
// The record is committed (append-only JSON array): CI clones the repo and must read it. An entry
// counts only when it is live (not superseded), for the version being shipped, observed
// `prompt-shown`, and taken against the AdMob app id the project points at now — repointing the ads
// configuration expires the sighting. `prompt-absent` is a finding, never a pass.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ATT_RECORD = ".playdreams/var/release/att-prompt.json";

// EU-27 + EEA (IS, LI, NO) + GB/UK + CH. Inside these regions a GDPR consent form presents in the
// same launch flow, so a witness there has seen two dialogs; outside, the sighting is unambiguous.
export const EEA_REGIONS = new Set(
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE IS LI NO GB UK CH".split(
    " ",
  ),
);

// "en-GB" → "GB", "zh_Hant_TW" → "TW", "en" → null. The region is the last 2-letter subtag after
// the language.
export function regionOf(locale) {
  const parts = String(locale ?? "")
    .trim()
    .split(/[-_]/)
    .slice(1);
  const region = parts.reverse().find((p) => /^[A-Za-z]{2}$/.test(p));
  return region ? region.toUpperCase() : null;
}

export function readAttRecords(root, { readFileFn = readFileSync } = {}) {
  let text;
  try {
    text = readFileFn(join(root, ATT_RECORD), "utf8");
  } catch {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e === "object") : [];
  } catch {
    return [];
  }
}

export function readAttAttestation(root, version, { admobAppId = "", readFileFn } = {}) {
  const v = String(version ?? "").trim();
  if (!v)
    return {
      attested: false,
      entry: null,
      reason:
        "no marketing version to attest against (pass --short-version or set application/short_version)",
    };
  const all = readAttRecords(root, { readFileFn });
  if (!all.length)
    return { attested: false, entry: null, reason: `no ATT record at ${ATT_RECORD}` };
  const live = all.filter((e) => e.version === v && !e.superseded);
  if (!live.length)
    return {
      attested: false,
      entry: null,
      reason: `${ATT_RECORD} holds no live entry for version ${v} (recorded: ${[...new Set(all.map((e) => e.version))].join(", ") || "none"})`,
    };
  const shown = live.filter((e) => e.observed === "prompt-shown");
  if (!shown.length)
    return {
      attested: false,
      entry: live[0],
      reason: `version ${v} was witnessed as ${live[0].observed} — the prompt did not appear; that is a finding, not a pass`,
    };
  const current = String(admobAppId ?? "");
  const match = shown.find((e) => !e.admobIosAppId || e.admobIosAppId === current);
  if (!match)
    return {
      attested: false,
      entry: shown[0],
      reason: `the sighting for ${v} was taken against AdMob app ${shown[0].admobIosAppId}, but the project now points at ${current || "no AdMob app"} — the record has expired; look again`,
    };
  return {
    attested: true,
    entry: match,
    reason: `${match.witness} saw it on ${match.device} (${match.locale}) at ${match.recordedAt}`,
  };
}
