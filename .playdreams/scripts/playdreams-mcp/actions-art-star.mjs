// art_star: star or unstar one image from chat — the same request as the Gallery's star toggle
// (POST gallery/star, art-gallery-star-route.mjs). Stars live in the home's
// .playdreams/var/art/stars.json, an overlay: a starred image keeps its other categories. The
// Starred group is `studio_filter { category: "starred" }` on the page and `art_list { starred:
// true }` for the session. `read` scope: it writes only the home's stars file, never a checkout.
import { starRequest } from "../art-gallery-star-route.mjs";
import { loadIndex } from "../art-registry.mjs";
import { projectIdentity } from "../lib/art-project.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export const ART_STAR_ACTIONS = [
  {
    name: "art_star",
    kind: "domain",
    scope: "read", // writes the home's stars file only, never a checkout
    paid: false,
    destructive: false,
    description:
      "Star or unstar one image (artId). Starred images form the Gallery's Starred group and keep their other groups.",
    schema: {
      type: "object",
      properties: {
        artId: { type: "string", pattern: "^[A-Za-z0-9-]{1,100}$" },
        starred: { type: "boolean" },
      },
      required: ["artId", "starred"],
      additionalProperties: false,
    },
    handler: (a, deps) => {
      const r = deps?.studio?.repoRoot;
      if (typeof r !== "string" || !r)
        throw fail(503, "NO_STUDIO", "the studio store is not mounted");
      const home = projectIdentity(r).home;
      const out = starRequest(home, a, { records: loadIndex(home).records });
      // Open Gallery tabs repaint at once (studio-chat.js -> ss:art -> gallery-star.js).
      const { artId, starred, rev, count } = out;
      deps.hub?.broadcast?.("art", { kind: "star", artId, starred, rev, count });
      return out;
    },
  },
];
