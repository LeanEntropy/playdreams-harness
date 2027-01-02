// Per-model knowledge for the OpenAI GPT-image models: how each is called, what it accepts and how
// to prompt it. Pure data, no imports — jen-config.mjs (the lowest module in the generator's import
// graph) derives OPENAI_IMAGE_MODEL_IDS from it. Every fact cites an official page in `sources`;
// anything those pages do not state is listed in `unverified` and resolved conservatively (flat key
// instead of native alpha, the lowest documented ref cap, unpriced).
// Checked 2026-11-17. Prices: OpenAI's own cost calculator (lib/openai-image-pricing.mjs), 2026-12-09.
const GUIDE = "https://developers.openai.com/api/docs/guides/image-generation";
const PROMPTING = "https://developers.openai.com/api/docs/guides/image-prompting";
const EDIT_REF = "https://developers.openai.com/api/reference/resources/images/methods/edit";
const GEN_REF = "https://developers.openai.com/api/reference/resources/images/methods/generate/";
const PRICING = "https://developers.openai.com/api/docs/pricing";
const CALCULATOR = `${GUIDE}#calculating-costs`;
const PRICE_NOTE =
  "per image from OpenAI's official cost calculator (output tokens x $30/1M); auto quality is unpriced";

const API = { generate: "POST /v1/images/generations", edit: "POST /v1/images/edits (multipart)" };
// The three standard sizes every GPT-image model takes (GEN_REF "size"). Custom WxH sizes exist on
// the 2.x models, but the studio offers only these, so only these are validated.
const STANDARD_SIZES = ["1024x1024", "1024x1536", "1536x1024"];
const TIERS_25 = ["low", "medium", "high", "xhigh", "max", "auto"];

const SHARED_DOS = [
  "Number every reference image and state its role (image 1: subject, image 2: style).",
  "For an edit, say what to change AND what to keep unchanged.",
  "Put any required wording in quotes and describe its position and typography; ask for no other text.",
];
const SHARED_DONTS = [
  "Do not describe a backdrop, scene or floor when you want a cut-out: prompt text outranks the background field.",
  "Do not send input_fidelity on edits.",
];

const GIF = {
  outputFormat: "gif",
  endpoints: ["generations", "edits"],
  frameCount: { min: 2, max: 16, default: 9 },
  frameDurationMs: { min: 20, max: 2000, step: 10, default: 200 },
  size: "auto or WIDTHxHEIGHT, both multiples of 16",
  limits: "no streaming, no partial images, no custom output_compression",
  price: "same per-token rates as a still image; no per-GIF price is published (unpriced)",
};

const gpt26 = (id, label, note, extraDos) => ({
  id,
  backend: "openai",
  label,
  note,
  family: "gpt-image-2",
  snapshots: [],
  aliases: [],
  api: API,
  maxRefs: 16,
  transparency: "native-alpha",
  sizes: STANDARD_SIZES,
  qualities: TIERS_25,
  edit: { refs: true, mask: true, markup: true },
  capabilities: {
    svg: "output_format svg on generations only, n=1, no streaming",
    gif: GIF,
    markup: "markup-guided edits on /v1/images/edits; the overlay applies to the first image only",
    complexity: "complexity low|medium|high, default high; no separate fee",
  },
  unpriced: null,
  price: PRICE_NOTE,
  latency: "complex prompts can take up to 2 minutes; higher complexity adds latency",
  prompting: {
    template: "labeled-sections",
    refStyle: "numbered-roles",
    transparencyPhrase: "isolated subject on a fully transparent background",
    dos: [
      "Organize complex prompts as labeled sections: scene, subject, details, constraints.",
      "For a cut-out, ask for an isolated subject in the prompt AND set background transparent.",
      "Start targeted edits at low complexity; use high for open-ended layouts.",
      ...extraDos,
      ...SHARED_DOS,
    ],
    donts: ["Do not ask for a drawn checkerboard: it is not transparency.", ...SHARED_DONTS],
  },
  sources: [
    GUIDE,
    PROMPTING,
    EDIT_REF,
    GEN_REF,
    PRICING,
    CALCULATOR,
    `https://developers.openai.com/api/docs/models/${id}`,
  ],
  unverified: [
    "max reference images is the API reference's general GPT-image cap of 16, not a 2.6-specific figure",
    "the API reference's background description does not list 2.6 yet; the prompting guide says both 2.6 models support transparent backgrounds",
  ],
});

const gpt25 = (id, label, note, extraDos) => ({
  id,
  backend: "openai",
  label,
  note,
  family: "gpt-image-2",
  snapshots: [`${id}-2026-09-08`],
  aliases: [],
  api: API,
  maxRefs: 16,
  transparency: "native-alpha",
  sizes: STANDARD_SIZES,
  qualities: TIERS_25,
  edit: { refs: true, mask: true, markup: false },
  capabilities: {
    customSizes: "WxH multiples of 16, ratio 1:3 to 3:1; above 2560x1440 is experimental",
  },
  unpriced: null,
  price: PRICE_NOTE,
  latency: "complex prompts can take up to 2 minutes",
  prompting: {
    template: "clauses",
    refStyle: "numbered-roles",
    transparencyPhrase: null,
    dos: [
      "Use xhigh or max only when they fix an unmet quality requirement within your latency budget.",
      ...extraDos,
      ...SHARED_DOS,
    ],
    donts: SHARED_DONTS,
  },
  sources: [GUIDE, PROMPTING, EDIT_REF, GEN_REF, PRICING, CALCULATOR],
  unverified: [],
});

export const OPENAI_PROFILES = [
  gpt26(
    "gpt-image-2.6-sunburst",
    "GPT-Image 2.6 Sunburst",
    "flagship: detail, precise edits, markup, SVG/GIF",
    ["Use it for hero art and precise edits where detail matters more than speed."],
  ),
  gpt26(
    "gpt-image-2.6-flare",
    "GPT-Image 2.6 Flare",
    "fast iteration, same parameters as Sunburst",
    [
      "Use it where speed matters most; compare against Sunburst with the same prompt, refs, size and quality.",
    ],
  ),
  gpt25("gpt-image-2.5-flare", "GPT-Image 2.5 Flare", "default for reference art", [
    "Small, fast model: the iteration default.",
  ]),
  gpt25("gpt-image-2.5-sunburst", "GPT-Image 2.5 Sunburst", "slower — hero art, not iteration", [
    "Optimized for quality: hero art.",
  ]),
  // Not offered any more: OpenAI shuts it and its snapshot down (https://developers.openai.com/api/docs/deprecations,
  // checked 2026-12-30). The entry stays, so that old records keep their name and price.
  {
    id: "gpt-image-2",
    retired: {
      from: "10 February 2027",
      use: ["gpt-image-2.5-flare", "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
    },
    backend: "openai",
    label: "GPT-Image 2",
    note: "retired; flat key, no native alpha",
    family: "gpt-image-2",
    snapshots: ["gpt-image-2-2026-04-21"],
    aliases: [],
    api: API,
    maxRefs: 16,
    // The API reference calls its transparency "in preview"; a field run (2026-11) got HTTP 400 on
    // background:"transparent", so the harness keys it instead.
    transparency: "flat-key+jen-remove-bg",
    sizes: STANDARD_SIZES,
    qualities: ["low", "medium", "high", "auto"],
    edit: { refs: true, mask: true, markup: false },
    capabilities: {
      customSizes: "any WxH within its edge and pixel limits; always high input fidelity",
    },
    unpriced: null,
    price: PRICE_NOTE,
    latency: "square sizes are typically fastest",
    prompting: {
      template: "clauses",
      refStyle: "numbered-roles",
      transparencyPhrase: null,
      dos: SHARED_DOS,
      donts: SHARED_DONTS,
    },
    sources: [GUIDE, PROMPTING, EDIT_REF, GEN_REF, PRICING, CALCULATOR],
    unverified: ["native transparency: documented as preview; the harness uses the flat key"],
  },
];
