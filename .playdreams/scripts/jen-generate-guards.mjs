// jen-generate-guards — the adoption rules jen-generate-cli.mjs applies to every run, in code:
// exact words are never painted by an image model (text-overlay renders them), a character that has
// an identity sheet is only generated through --character (so the baseline pin cannot be skipped
// by leaving the flag off), and every image written is graded by jen-asset-qa before it counts as ok.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { retiredReason } from "./image-model-profiles.mjs";
import { qaFiles } from "./jen-asset-qa.mjs";
import { SHEET_DIR } from "./jen-character-sheet.mjs";
import { parseHex } from "./lib/hex-rgb.mjs";
import { RUNCOMFY_GPT_IMAGE_2, RUNCOMFY_GPT_REFS } from "./runcomfy-models.mjs";
import { alphaStrategyFor } from "./transparency.mjs";

// A prompt asks a model to paint words when it quotes a literal AND says it is text: a sign reading
// "OPEN", a title "Star Rush". A quote alone is not enough ("cozy" as a mood word stays allowed).
// Straight and curly double quotes; single quotes are apostrophes, and a quote right after a digit
// is an inch mark.
const QUOTED_TEXT_RE = /(?<!\d)["“”]([^"“”]*\p{L}[^"“”]*)["“”]/u;
const TEXT_CUE_RE =
  /\b(texts?|says|saying|said|labels?|labell?ed|titles?|titled|signs?|signage|captions?|captioned|words?|worded)\b/i;

export function paintedTextOf(prompt) {
  const text = QUOTED_TEXT_RE.exec(prompt ?? "")?.[1] ?? null;
  return text != null && TEXT_CUE_RE.test(prompt) ? text : null;
}

export function enforcePaintedText(items) {
  for (const item of items) {
    if (item.allowPaintedText) continue;
    const text = paintedTextOf(item.prompt);
    if (text != null)
      throw new Error(
        `${item.label ?? item.outPath}: the prompt asks the model to paint the words "${text}". Generate the art without them and render the text with the text-overlay skill (node .playdreams/scripts/text-overlay.mjs), then composite it. For deliberate unreadable in-world text, pass --allow-painted-text.`,
      );
  }
  return items;
}

export function characterSheetNames(root = ".", fsLike = { existsSync, readdirSync }) {
  const dir = join(root, SHEET_DIR);
  if (!fsLike.existsSync(dir)) return [];
  return fsLike
    .readdirSync(dir)
    .flatMap((f) => /^character-sheet-([a-z0-9][a-z0-9-]*)\.json$/.exec(f)?.[1] ?? []);
}

// The asset key (label) names a character when it IS the name or starts with "<name>-" / "<name>_".
export function characterForKey(key, names) {
  const k = String(key ?? "").toLowerCase();
  if (!k) return null;
  return (
    [...names]
      .sort((a, b) => b.length - a.length)
      .find((n) => k === n || k.startsWith(`${n}-`) || k.startsWith(`${n}_`)) ?? null
  );
}

export function enforceCharacterRoute(items, names) {
  for (const item of items) {
    if (item.character) continue;
    const name = characterForKey(item.assetKey ?? item.label, names);
    if (name)
      throw new Error(
        `${item.label}: ${name} has an identity sheet, so generate it with --character ${name} (it regenerates from the approved baseline); see the character-identity skill.`,
      );
  }
  return items;
}

// Grade one written image. Only PNGs are graded (the harness decodes PNG only); anything else, or a
// dry run with no file, returns null — nothing to grade, which is not a pass.
export function qaGenerated(req, imagePath, fsLike = { existsSync, readFileSync }) {
  if (!imagePath || !/\.png$/i.test(imagePath) || !fsLike.existsSync(imagePath)) return null;
  const strategy = alphaStrategyFor(req);
  const opts = {
    expect: strategy === "none" ? "opaque" : "alpha",
    key: strategy === "flat-key" ? parseHex(req.flatKeyColor) : null,
  };
  return qaFiles([{ path: imagePath, buf: fsLike.readFileSync(imagePath) }], opts).v;
}

// A gpt-image-* id only runs on the openai backend. With no --backend, `it.backend || default`
// used to hand it to the configured default (RunComfy), which drops the reference images; so the
// backend is inferred from the id, and an explicit backend that contradicts it is refused. The one
// exception is gpt-image-2 on RunComfy, which RunComfy serves under its own id, without references.
// A model that OpenAI retired is refused here, before any price or spend.
export function inferModelBackend(items) {
  return items.map((it) => {
    const { id } = RUNCOMFY_GPT_IMAGE_2;
    if (it.model === id || (it.model === "gpt-image-2" && it.backend === "runcomfy")) {
      if (it.refs?.length) throw new Error(RUNCOMFY_GPT_REFS);
      return { ...it, backend: "runcomfy", model: id };
    }
    if (!/^gpt-image-/.test(String(it.model ?? ""))) return it;
    const retired = retiredReason(it.model);
    if (retired) throw new Error(`--model ${retired}`);
    if (!it.backend) return { ...it, backend: "openai" };
    if (it.backend !== "openai")
      throw new Error(
        `--model ${it.model} is an OpenAI model but --backend ${it.backend} was given; drop --backend or use --backend openai`,
      );
    return it;
  });
}
