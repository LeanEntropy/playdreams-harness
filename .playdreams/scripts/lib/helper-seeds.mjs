// Helper seeds (GAME_FACING_SEEDS entries with `beside`) exist only for the script they sit beside:
// the HARNESS screenshot.gd preloads capture_flow.gd & co. by a bare relative file name. A project
// that keeps its OWN screenshot.gd does not use them, and installing them anyway puts harness files
// inside the self-contained game dir for nothing (the containment rule).
//
// `anchorText` is what sits at the anchor's destination BEFORE this install: null when nothing does,
// in which case the harness copy is about to land there (unless the project declined it).
// `anchorStock`: the anchor is a stock harness copy (any version), which this install refreshes
// to the current one — so the helper is in use even when the OLD text predates it.
export function helperInUse({
  helperRel,
  anchorText,
  anchorDeclined = false,
  anchorStock = false,
}) {
  if (anchorText === null || anchorText === undefined) return !anchorDeclined;
  if (anchorStock) return true;
  const name = String(helperRel).replaceAll("\\", "/").split("/").pop();
  return String(anchorText).includes(name);
}

export function unusedHelpersNote(paths) {
  if (!paths.length) return null;
  const names = paths.map((p) => p.split("/").pop()).join(", ");
  return `[install] note: this project's own screenshot.gd does not use ${names} — not installed in the game dir.`;
}
