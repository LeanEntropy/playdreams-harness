// skill-offer-state — an unanswered gap offer is named ONCE per channel (Stop, SessionStart), so a
// project asks its one question without nagging. Status lines for accepted gaps are not questions
// and repeat until the gap is done. A broken state file can repeat an offer; it never crashes a hook.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { offerLines } from "./skill-offers.mjs";

export const OFFER_STATE = ".playdreams/var/lessons/skill-offers.json";
export const CHANNELS = ["stop", "sessionStart"];

/** `{ state, writable }` — a missing file is `{}` and writable; an unreadable one is not writable. */
function readState(path, fsLike) {
  try {
    if (!fsLike.existsSync(path)) return { state: {}, writable: true };
    const v = JSON.parse(fsLike.readFileSync(path, "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) return { state: v, writable: true };
  } catch {
    /* fall through: unreadable */
  }
  return { state: {}, writable: false };
}

function writeState(path, state, fsLike) {
  try {
    fsLike.mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    fsLike.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
    fsLike.renameSync(tmp, path);
  } catch {
    /* best effort: the worst case is an offer named again */
  }
}

/** The `[skills]` lines for `channel`: undelivered offers plus every accepted-open status line. */
export function deliverOffers(
  root,
  candidates,
  channel,
  { fsLike = nodeFs, now = () => new Date().toISOString() } = {},
) {
  if (!CHANNELS.includes(channel))
    throw new Error(`unknown offer channel "${channel}" — one of ${CHANNELS.join(", ")}`);
  const path = join(root, OFFER_STATE);
  const { state, writable } = readState(path, fsLike);
  const gaps = (candidates ?? []).filter((c) => c?.kind === "skill-gap");
  const offered = gaps.filter((c) => c.status === "proposed" && !state[c.id]?.[channel]);
  const shown = gaps.filter(
    (c) => c.status === "accepted-open" || (c.status === "proposed" && offered.includes(c)),
  );
  const lines = offerLines(shown, { exists: (rel) => fsLike.existsSync(join(root, rel)) });
  if (offered.length && writable) {
    const ts = now();
    for (const c of offered) state[c.id] = { ...state[c.id], [channel]: ts };
    writeState(path, state, fsLike);
  }
  return lines;
}
