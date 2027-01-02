// art_extract: pull a layer out of one image with Nano Banana 3 perception (a mask cutout by text or
// by box/point, a surface normal map, a depth map). A thin entry over art_generate_image's
// `perceive` job: the same resolve, quote, approval and handler, so a request planned here has the
// same plan digest and price as `art-gen.mjs generate --perceive`. Rename it here only.
import { EXTRACT_FIELDS } from "../art-gen-args-perceive.mjs";
import { ART_ACTIONS } from "./actions-art.mjs";

export const EXTRACT_ACTION = "art_extract";

const gen = () => ART_ACTIONS.find((a) => a.name === "art_generate_image");

/** art_extract's flat fields as the art_generate_image job they stand for. */
export const toJob = ({ fromImageId, out, subject, ...one }) => ({
  ...(subject ? { subject } : {}),
  ...(fromImageId ? { fromImageId } : {}),
  ...(out ? { out } : {}),
  perceive: [one],
});

export const ART_EXTRACT_ACTIONS = [
  {
    name: EXTRACT_ACTION,
    kind: "domain",
    paid: true,
    destructive: false,
    scope: "write",
    target: "store",
    button: false,
    description:
      "Extract a layer from one image (paid, Nano Banana 3): mode mask (cutout by target text, or boxes/points), normals or depth. Same approval flow as art_generate_image.",
    schema: {
      type: "object",
      properties: {
        ...EXTRACT_FIELDS,
        fromImageId: { type: "string", pattern: "^i-[0-9]{3,6}$" },
        out: {
          type: "string",
          maxLength: 400,
          description: "repo-relative .png for the main output",
        },
        subject: { type: "string", pattern: "^[a-z][a-z0-9-]{0,62}$" },
      },
      required: ["mode"],
      additionalProperties: false,
    },
    quote: (a, deps) => gen().quote(toJob(a), deps),
    resolve: (a, deps) => gen().resolve(toJob(a), deps),
    handler: (a, deps, meta) => gen().handler(toJob(a), deps, meta),
    sampleArgs: { mode: "mask", source: "art/gem.png", target: "the gem" },
  },
];
