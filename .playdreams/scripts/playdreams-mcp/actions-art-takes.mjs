// The art group's non-paid take entries (Task 2.4): cancel an in-flight take (destructive: invoke
// asks approvals.confirm first), approve a take as the action's selection, re-clean a take's frames.
// Each calls the picker routes' own store function in-process. deps = { studio, cancelTake? }.
import { recleanTake } from "../sprite-studio-reclean.mjs";
import { cancelTake } from "../sprite-studio-take-cancel.mjs";
import { providerForTake, realProviderCtx } from "../sprite-studio-take-plan.mjs";
import { approveTake } from "../sprite-studio-takes.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const studioOf = (deps) => {
  if (!deps?.studio?.root) throw fail(503, "NO_STUDIO", "the studio store is not mounted");
  return deps.studio;
};
const ID = { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" };
const TAKE_ID = { type: "string", pattern: "^t-[0-9]{3,6}$" };
const TAKE_IDS = { characterId: ID, actionId: ID, takeId: TAKE_ID };
const REV = { type: "integer", minimum: 0, description: "the character's revision (If-Match)" };
const int = (minimum, maximum, description) => ({ type: "integer", minimum, maximum, description });
const closed = (properties, required = []) => ({
  type: "object",
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const entry = (name, description, schema, handler, over = {}) => ({
  name,
  kind: "domain",
  paid: false,
  destructive: false,
  description,
  schema,
  handler,
  ...over,
});

export const ART_TAKE_ACTIONS = [
  entry(
    "art_cancel",
    "Cancel an in-flight take (destructive: the artist confirms in the studio; retry with approval_request). The answer says whether the provider confirmed; an unconfirmed cancel keeps its reservation.",
    closed(TAKE_IDS, ["characterId", "actionId", "takeId"]),
    async (ids, deps) => {
      const studio = studioOf(deps);
      const provider = providerForTake(studio, ids);
      const pctx = studio.deps?.providerCtx ?? realProviderCtx(studio, provider);
      return (deps.cancelTake ?? cancelTake)(studio.root, ids, {
        provider,
        ctx: pctx,
        iso: studio.now,
      });
    },
    { destructive: true, scope: "write", target: "store" },
  ),
  entry(
    "art_approve_take",
    "Make a take the action's selected take (If-Match: rev). Re-approving an earlier take restores its selection and sheet.",
    closed({ ...TAKE_IDS, rev: REV }, ["characterId", "actionId", "takeId", "rev"]),
    ({ characterId, actionId, takeId, rev }, deps, meta) => {
      const studio = studioOf(deps);
      // meta.target: the call's resolved checkout, whose selection state moves (plan §9.6).
      const out = approveTake(studio.root, characterId, actionId, takeId, {
        ifMatchRev: rev,
        now: studio.now,
        target: meta?.target,
      });
      return { rev: out.rev, clean: out.clean };
    },
    { scope: "write", target: "checkout" },
  ),
  entry(
    "art_reclean",
    "Re-key a take's kept raw frames to a new clean set with a background key colour (r, g, b 0..255, tolerance 0..100; If-Match: rev). The raw frames are never touched.",
    closed(
      {
        ...TAKE_IDS,
        rev: REV,
        r: int(0, 255, "red"),
        g: int(0, 255, "green"),
        b: int(0, 255, "blue"),
        tolerance: { type: "number", minimum: 0, maximum: 100 },
        maxdim: int(1, 4096, "output size cap"),
      },
      ["characterId", "actionId", "takeId", "rev", "r", "g", "b", "tolerance"],
    ),
    ({ characterId, actionId, takeId, rev, r, g, b, tolerance, maxdim }, deps, meta) => {
      const studio = studioOf(deps);
      const out = recleanTake(studio.root, {
        characterId,
        actionId,
        takeId,
        key: { r, g, b, tolerance },
        maxdim,
        ifMatchRev: rev,
        now: studio.now,
        target: meta?.target,
      });
      return { rev: out.rev, cleanCount: out.cleanCount };
    },
    { scope: "write", target: "checkout" },
  ),
];
