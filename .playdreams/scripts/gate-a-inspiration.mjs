// gate-a-inspiration — Gate A (art direction) is stamped only after Jen's inspiration record for
// the art-direction surface passes jen-inspiration-check: directions were widened with a replayable
// wildcard draw, not averaged to the obvious. Exempt where there is no open direction to choose: a
// user skip, the prototype lane (/promote backfills the direction the game already has), an imported
// game (setup-game), and the reference lane (the footage is the direction).
import { surfaceProblem } from "./jen-inspiration-check.mjs";

export function inspirationRequired(s, variant) {
  if (variant === "skipped-by-user") return false;
  if (s?.lane === "prototype" || s?.intake === "import") return false;
  return (s?.referenceIntake?.status ?? "none") === "none";
}

// null when Gate A may be stamped, else the refusal message.
export function gateAInspirationRefusal(s, variant, { root = ".", problem = surfaceProblem } = {}) {
  if (!inspirationRequired(s, variant)) return null;
  const why = problem(root, "art-direction");
  return why
    ? `Gate A needs a passing inspiration record before it is stamped: ${why}. Jen runs the inspiration skill; check with node .playdreams/scripts/jen-inspiration-check.mjs --surface art-direction.`
    : null;
}
