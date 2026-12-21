// Per-model knowledge for Google's Nano Banana (Gemini image) models. Pure data, no imports. Same
// rules as image-model-profiles-openai.mjs: every fact cites an official page, anything unstated is
// listed in `unverified` and resolved conservatively. ai.google.dev/gemini-api/docs/* now redirects
// to aistudio.google.com/docs/*, so the final URLs are cited. Checked 2026-11-17; sizes and Nano
// Banana 3 checked 2026-12-09. Prices live only in PRICING (lib/google-image-pricing.mjs).
const MODELS = "https://aistudio.google.com/docs/models.md.txt";
const IMAGE_GEN = "https://aistudio.google.com/docs/image-generation?generate-content=true";
const PRICING = "https://aistudio.google.com/docs/pricing";

const API = {
  generate: "POST /v1beta/models/{id}:generateContent (responseModalities IMAGE, imageConfig)",
  edit: "same call: the source and reference images ride as inline_data parts",
};
// Each size is the model's real output at 1:1, 2:3 and 3:2 (IMAGE_GEN's per-model resolution
// tables); jen-generate-gemini.mjs maps it to aspectRatio + imageSize.
const SIZES_3 = ["1024x1024", "848x1264", "1264x848"];
const NB3_SIZES = ["1024x1024", "832x1248", "1248x832", "2048x2048", "1664x2496", "2496x1664"];
const NB3_GUIDE =
  "https://cloud.google.com/blog/products/ai-machine-learning/ultimate-prompting-guide-for-nano-banana";
const NB3_ALPHA =
  "https://docs.cloud.google.com/gemini/platform/models/capabilities/transparent-images";

const DOS = [
  "Describe the scene in rich, specific detail (materials, styling) rather than a keyword list.",
  "For illustrations, name the style, subject and medium, and specify line weight and colors.",
  "State what the image is for; the purpose changes the output.",
  "Use camera language (wide-angle, low-angle) to control composition.",
  "Describe what you want, not what you don't (an empty street, not 'no cars').",
  "When editing, describe the features that must stay (face, logo) and say they must not change.",
];
const DONTS = [
  "Do not ask for a transparent background: the model does not generate one; the harness paints a flat key and removes it.",
  "Do not rely on an exact number of output images.",
];

const nano = (id, label, note, over) => ({
  id,
  backend: "google",
  label,
  note,
  family: "nano-banana",
  snapshots: [],
  aliases: [],
  api: API,
  maxRefs: 14,
  transparency: "flat-key+jen-remove-bg",
  sizes: SIZES_3,
  qualities: null,
  edit: { refs: true, mask: false, markup: false },
  capabilities: {},
  unpriced: null,
  latency: null,
  prompting: {
    template: "clauses",
    refStyle: "role-list",
    transparencyPhrase: null,
    dos: DOS,
    donts: DONTS,
  },
  sources: [MODELS, IMAGE_GEN, PRICING],
  unverified: [],
  ...over,
});

export const GOOGLE_PROFILES = [
  nano("gemini-nano-banana-3", "Nano Banana 3", "native alpha; 1K or 2K", {
    transparency: "native-alpha",
    // The 2026-12-09 live run returned real RGBA with a faint grey haze (alpha 1-47) across the
    // background, which failed asset QA (halo, clipped). Zeroing alpha below 48 cleared both.
    alphaFloor: 48,
    sizes: NB3_SIZES,
    capabilities: {
      refBreakdown: "up to 10 object images + 4 character images, 14 in total",
      imageSizes: "1K, 2K offered (Google also lists 4K, 8K)",
      thinking: "minimal | medium (default) | high",
      notWired: "layer decomposition, layered SVG, direct upscale, mask editing, search grounding",
    },
    prompting: {
      template: "clauses",
      refStyle: "role-list",
      transparencyPhrase: "isolated on a transparent background, generous margin on all sides",
      dos: [
        ...DOS.slice(0, 4),
        "Prefer positive descriptions; targeted exclusions ('no logos, no extra text') and removals ('remove the mug') are fine.",
        "For a cutout, describe the subject isolated on a transparent background and state the shadow you want ('no cast shadow' or 'soft contact shadow').",
        "Quote every word of in-image text with its role; name the font; give hex colours.",
        "Edits: change + target + details + a keep clause ('Change nothing else'); for cutouts say 'keep exact original position and size'.",
        "Use 2K for dense text, fine texture or a hero asset; 1K for drafts, icons and volume.",
      ],
      donts: [
        "Do not mention a floor, plinth, checkerboard, white or solid background on a cutout, not even negated: the model may paint it.",
        "Do not trust alpha on glass, smoke, steam or splashes without checking: it can spill colour.",
        "Do not count on a full-bleed store icon: asked for edge to edge, the 2026-12-09 test drew an inset rounded tile on a plain backdrop.",
        "Do not rely on an exact number of output images.",
      ],
    },
    sources: [MODELS, IMAGE_GEN, PRICING, NB3_GUIDE, NB3_ALPHA],
    unverified: [
      "typical thinking-token count per image (the quote uses an estimate; the ledger records usageMetadata)",
      "the alpha floor (48) rests on one live sample",
    ],
  }),
  nano("gemini-nano-banana-2.1", "Nano Banana 2.1", "flat key", {
    capabilities: {
      refBreakdown: "up to 10 object images + 4 character images",
      imageSizes: "1K, 2K, 4K (no 512)",
      thinking: "minimal | medium (default) | high",
      extraAspectRatios: "1:4, 4:1, 1:8, 8:1",
    },
    sources: [
      MODELS,
      IMAGE_GEN,
      PRICING,
      "https://aistudio.google.com/docs/models/gemini-nano-banana-2.1",
    ],
    unverified: [
      "the owner's name 'Gemini 3.6 Flash': Google lists the image model as gemini-nano-banana-2.1",
    ],
  }),
  nano("gemini-3.1-flash-image", "Nano Banana 2 (Gemini 3.1 Flash Image)", "flat key", {
    aliases: ["gemini-3.1-flash-image-preview"],
    capabilities: {
      refBreakdown: "up to 10 object images + 4 character images",
      imageSizes: "512, 1K, 2K, 4K",
      thinking: "minimal (default) | high",
      extraAspectRatios: "1:4, 4:1, 1:8, 8:1",
    },
  }),
  nano(
    "gemini-3.1-flash-lite-image",
    "Nano Banana 2 Lite (Gemini 3.1 Flash-Lite Image)",
    "flat key, square only",
    {
      // Google gives no reference cap and calls it "not optimized for multiple reference inputs";
      // 3 is the lowest figure documented for the family (gemini-2.5-flash-image works best with 3).
      maxRefs: 3,
      // No aspect-ratio list is published for Lite and its price is listed at 1K only: square only.
      sizes: ["1024x1024"],
      capabilities: { thinking: "minimal (default) | high", search: "no Google Search grounding" },
      prompting: {
        template: "clauses",
        refStyle: "role-list",
        transparencyPhrase: null,
        dos: DOS,
        donts: [
          ...DONTS,
          "Do not lean on several references or multi-turn edits: it is not optimized for them.",
        ],
      },
      unverified: [
        "max reference images (capped at 3, the lowest documented figure in the family)",
        "aspect ratios (square only until Google lists them)",
      ],
    },
  ),
  nano("gemini-3-pro-image", "Nano Banana Pro (Gemini 3 Pro Image)", "flat key", {
    aliases: ["gemini-3-pro-image-preview"],
    capabilities: {
      refBreakdown:
        "up to 6 object + 5 character + 3 style images; 5 at high fidelity, 14 in total",
      imageSizes: "1K, 2K, 4K",
      thinking: "always on",
    },
  }),
];
