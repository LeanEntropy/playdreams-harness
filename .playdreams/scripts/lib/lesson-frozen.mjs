// NAMES KEPT FOR OLD COPIES, like lib/memory-frozen.mjs, of the lesson path that wrote into a role's
// log. The modules that had them re-export them. No current code uses them, and none writes a log.
export const LESSON_LANE = "lessons";
export const mergeInto = () => ({ merged: 0, numbers: [], ids: [] });
export const retractLaneEntry = () => null;
export const appendUpgrade = () => ({ row: null, appended: false });

/** An old lesson-apply.mjs did its log write in here: refused before anything is written. */
export function underLogLock(route, _dest, fn) {
  if (route.kind !== "md-log" && route.kind !== "project-memory") return fn();
  throw new Error(
    "a lesson is no longer written into a log. Take the shipped lesson-apply.mjs (its .harness-new file), or store it with agent-memory.mjs add",
  );
}
