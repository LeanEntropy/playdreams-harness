// COMPANION'S PAGE PARTITIONS, keyed by the agent id a page is authored for. Companion-owned
// configuration (owner directive, 2026-11-23: Companion and the agent infrastructure stay separate),
// so Companion code reads this and never the agent role registry. `pagePrefix` is the filename
// partition a writer's pages use (`_companion.md`); `lessonPagePrefix` names lesson-approval pages
// (lesson-companion.mjs). An id with no entry gets the generic `lesson` page. Pure data.
export const COMPANION_PARTITIONS = Object.freeze({
  civi: Object.freeze({ pagePrefix: "design-", lessonPagePrefix: "design-lesson" }),
  jen: Object.freeze({ pagePrefix: "art-", lessonPagePrefix: "art-lesson" }),
  dani: Object.freeze({ pagePrefix: "growth-", lessonPagePrefix: "growth-lesson" }),
  architect: Object.freeze({ lessonPagePrefix: "lesson" }),
  harness: Object.freeze({ lessonPagePrefix: "lesson" }),
});
