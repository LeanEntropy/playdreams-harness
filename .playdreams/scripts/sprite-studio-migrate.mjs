// Spec §4.6: the explicit `.sheet.json` version-2 migration over STORED sheets. It reads each stored
// FORMAT-1 `.neutral.json`, runs the pure upgradeNeutralSheet, and writes a `.sheet.json` VERSION-2
// file BESIDE it — the original is left in place, and nothing auto-upgrades on read (this runs ONLY
// from the store CLI's `upgrade-sheet` verb). `--action` narrows to one action; without it every
// action of the character that has a built sheet is migrated. An action with no sheet on disk is
// skipped; a stored sheet that is partial, unknown-version or unparseable makes the migration throw.
import { readFileSync } from "node:fs";
import { writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { StoreError } from "./sprite-studio-ids.mjs";
import { upgradeNeutralSheet } from "./sprite-studio-neutral.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { readCharacter } from "./sprite-studio-store-core.mjs";

export function upgradeStoredSheets(root, { characterId, actionId } = {}) {
  const p = paths(root);
  const doc = readCharacter(root, characterId);
  const targets = actionId ? [actionId] : doc.actions.map((a) => a.id);
  const upgraded = [];
  const skipped = [];
  for (const aid of targets) {
    let raw;
    try {
      raw = readFileSync(p.sheetMeta(characterId, aid), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") {
        skipped.push(aid);
        continue;
      }
      throw new StoreError("BAD_SHEET", `cannot read the stored sheet for "${aid}" (${e.code})`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new StoreError("BAD_SHEET", `the stored sheet for "${aid}" is not parseable JSON`);
    }
    writeJsonAtomic(p.sheetV2Meta(characterId, aid), upgradeNeutralSheet(parsed), p.tmp);
    upgraded.push({ actionId: aid, out: `actions/${aid}/${aid}.sheet.json` });
  }
  return { characterId, upgraded, skipped };
}
