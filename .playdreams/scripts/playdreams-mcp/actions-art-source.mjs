// art_set_source: record where one image came from — the same request as the Gallery drawer's
// "Set source" (POST gallery/source, art-gallery-source-route.mjs), on the registry's provenance
// model (art-source.mjs). `derived` links the image it was cut from, so art_lineage and the drawer
// show parent and child. `read` scope: it appends to the home's registry only, never a checkout.
import { sourceRequest } from "../art-gallery-source-route.mjs";
import { KIND_NAMES } from "../art-source.mjs";
import { projectIdentity } from "../lib/art-project.mjs";
import { actorFor } from "./art-actor.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const ref = (description) => ({ type: "string", maxLength: 400, description });

export const ART_SOURCE_ACTIONS = [
  {
    name: "art_set_source",
    kind: "domain",
    scope: "read", // appends to the home's registry only, never a checkout
    paid: false,
    destructive: false,
    description:
      "Record where an image came from: kind generated, screenshot (from a build), derived (cut out or cropped from parent), imported, hand-authored or other (needs note).",
    schema: {
      type: "object",
      properties: {
        artId: { type: "string", pattern: "^[A-Za-z0-9-]{1,100}$" },
        path: ref("the image's path or file name, instead of artId"),
        kind: { type: "string", enum: [...KIND_NAMES] },
        parent: ref("derived: the source image's artId, path or file name"),
        note: { type: "string", maxLength: 300 },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    validate: (a) => {
      if (!a.artId === !a.path) throw fail(400, "BAD_ARGS", "pass exactly one of artId or path");
    },
    handler: (a, deps, meta) => {
      const r = deps?.studio?.repoRoot;
      if (typeof r !== "string" || !r)
        throw fail(503, "NO_STUDIO", "the studio store is not mounted");
      const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
      const out = sourceRequest(projectIdentity(r).home, a, { actor });
      // Open Gallery tabs repaint the Source row at once (studio-chat.js -> ss:art).
      deps.hub?.broadcast?.("art", { kind: "source", artId: out.artId, source: out.source });
      return out;
    },
  },
];
