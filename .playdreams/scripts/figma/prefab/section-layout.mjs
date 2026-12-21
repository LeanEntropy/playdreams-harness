/**
 * section-layout — PURE (no I/O, no LLM) deterministic "organize the page" layout.
 * Arranges component frames into titled SECTIONS (by category — Buttons vs Popups)
 * sub-grouped by FAMILY (name-prefix, mirroring the Layer Lab catalog rows), and
 * returns absolute frame positions + section/group title placements. The caller
 * emits a use_figma payload that MOVES existing frames by node id (never recreate)
 * and draws the section headers.
 *
 * Same components in -> byte-identical layout out (golden-testable).
 */
import { packGrid } from "./prefab-figma-plan.mjs";

// Trailing variant tokens that distinguish colours/sizes/roles/states of one base
// family. Stripping them yields catalog-style family panels (Button01_*,
// Button_Round09_*, Button_Circle74_*, Popup01_Basic_*, Popup_Chat_*, …).
const COLORS = new Set([
  "Blue",
  "Red",
  "Green",
  "White",
  "Dark",
  "Gray",
  "DarkGray",
  "Mint",
  "Pink",
  "PInk",
  "Purple",
  "Sky",
  "Yellow",
  "Orange",
  "Navy",
  "Lilac",
  "Magenta",
  "Black",
  "Brown",
  "Gold",
  "Silver",
]);
const SIZES = new Set(["l", "s", "m", "lg"]);
const ROLES = new Set(["BtnText", "BtnIcon", "BtnIconText", "Icon", "Text", "Num", "Divided"]);
const STATES = new Set(["Lock", "f", "n", "Light", "Bg", "Light1", "Light2"]);

/** Family key = the name with trailing colour/size/role/state tokens stripped. */
export function familyOf(name) {
  const parts = String(name).split("_");
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (COLORS.has(last) || SIZES.has(last) || ROLES.has(last) || STATES.has(last)) parts.pop();
    else break;
  }
  return parts.join("_");
}

const CATEGORY_TITLE = { button: "Buttons", popup: "Popups", frame: "Frames", label: "Labels" };
function sectionTitle(cat) {
  return CATEGORY_TITLE[cat] || (cat ? cat[0].toUpperCase() + cat.slice(1) : "Components");
}

/**
 * @param components [{ name, category, w, h }]
 * @param opts { originX, originY, maxRowW, frameGap, groupGap, sectionGap,
 *               sectionTitleH, groupTitleH }
 * @returns { sections:[{category,title,x,y,w,h,groups:[{family,title,x,y,w,h}]}],
 *            titles:[{kind:"section"|"group",text,x,y,size}],
 *            placements:[{name,x,y}] }
 */
export function layoutSections(components, opts = {}) {
  const originX = opts.originX ?? 0;
  const originY = opts.originY ?? 0;
  const maxRowW = opts.maxRowW ?? 3600;
  const frameGap = opts.frameGap ?? 48;
  const groupGap = opts.groupGap ?? 120;
  const sectionGap = opts.sectionGap ?? 320;
  const sectionTitleH = opts.sectionTitleH ?? 140;
  const groupTitleH = opts.groupTitleH ?? 64;

  // group: category -> family -> [components]
  const byCat = new Map();
  for (const c of components) {
    if (!byCat.has(c.category)) byCat.set(c.category, new Map());
    const fam = byCat.get(c.category);
    const key = familyOf(c.name);
    if (!fam.has(key)) fam.set(key, []);
    fam.get(key).push(c);
  }

  const sections = [];
  const titles = [];
  const placements = [];
  let cursorY = originY;

  for (const category of [...byCat.keys()].sort()) {
    const secX = originX;
    const secTop = cursorY;
    titles.push({ kind: "section", text: sectionTitle(category), x: secX, y: secTop, size: 96 });
    let gy = secTop + sectionTitleH;
    let secMaxW = 0;

    const families = byCat.get(category);
    const groupBoxes = [];
    const memberNames = [];
    for (const family of [...families.keys()].sort()) {
      const items = families
        .get(family)
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name));
      titles.push({ kind: "group", text: family, x: secX, y: gy, size: 40 });
      const gridTop = gy + groupTitleH;
      const placed = packGrid(
        items.map((c) => ({ name: c.name, w: c.w, h: c.h })),
        { maxRowW, gap: frameGap },
      );
      let gW = 0,
        gH = 0;
      for (const p of placed) {
        placements.push({ name: p.name, x: secX + p.x, y: gridTop + p.y });
        memberNames.push(p.name);
        gW = Math.max(gW, p.x + p.w);
        gH = Math.max(gH, p.y + p.h);
      }
      groupBoxes.push({ family, title: family, x: secX, y: gy, w: gW, h: groupTitleH + gH });
      secMaxW = Math.max(secMaxW, gW);
      gy = gridTop + gH + groupGap;
    }

    const sectionH = gy - groupGap - secTop; // trim the trailing group gap
    sections.push({
      category,
      title: sectionTitle(category),
      x: secX,
      y: secTop,
      w: Math.max(secMaxW, 400),
      h: sectionH,
      groups: groupBoxes,
      memberNames,
    });
    cursorY = secTop + sectionH + sectionGap;
  }

  return { sections, titles, placements };
}
