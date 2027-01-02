// The clean-up every image prompt gets: quality slop and artist credits out, palette and a
// readability cue in.
const SLOP =
  /\b(8k|4k|hyper-?real(istic)?|photoreal(istic)?|masterpiece|ultra[- ]?detailed|trending on artstation|cinematic lighting|ray[- ]?traced)\b/gi;
// An artist is a name in credit position (", by Jane Painter", "art by Jane Painter") or one of the
// names prompts borrow most. Any other "by Two Words" is ordinary text: "a cabin by Lake Tahoe".
const ARTIST =
  /(?<=(?:^|,|;|\b(?:art|artwork|painting|painted|illustration|illustrated|drawn|drawing|designed|sketch|sketched|style))\s*)\bby (?!(?:\w+ )?(?:Lake|Mount|River|Bay|Castle|Bridge|Street|Square|Park|Beach|Falls|Harbou?r|Forest|Valley|Island|Hill|Tower|Rock|Creek|Canyon)\b)[A-Z][a-z]+ [A-Z][a-z]+\b|\bby (?:Greg Rutkowski|Alphonse Mucha|Makoto Shinkai|Hayao Miyazaki|James Jean|Craig Mullins|Frank Frazetta|Norman Rockwell|Studio Ghibli)\b/g;
const HEX = /^#[0-9a-f]{3,8}$/i;

// A palette is a list, a name -> colour map, or grouped (name -> { hex, role }, or nested maps). Top
// level strings pass as written; inside a group only its colours do, never its role or notes.
function paletteColors(palette, nested = false) {
  if (typeof palette === "string") return !nested || HEX.test(palette) ? [palette] : [];
  if (!palette || typeof palette !== "object") return [];
  if (typeof palette.hex === "string") return [palette.hex];
  return Object.values(palette).flatMap((v) => paletteColors(v, nested || typeof v === "object"));
}

export function desloppify(prompt, artDirection = {}) {
  let p = String(prompt).replace(SLOP, "").replace(ARTIST, "");
  p = p
    .replace(/\s*,\s*,/g, ",")
    .replace(/\s{2,}/g, " ")
    .replace(/(,\s*)+$/g, "")
    .trim();
  const palette = paletteColors(artDirection.palette).slice(0, 4).join(", ");
  const additions = [];
  if (palette && !p.includes(palette)) additions.push(`palette: ${palette}`);
  if (!/64px/i.test(p)) additions.push("readable at 64px");
  return additions.length ? `${p}, ${additions.join(", ")}` : p;
}
