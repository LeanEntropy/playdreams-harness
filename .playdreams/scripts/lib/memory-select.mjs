// WHICH MEMORY FITS THIS TASK. Pure word matching: no model, no service. The dispatch side turns a
// description and prompt into at most TASK_WORDS words plus `feature:<id>` / `platform:<p>` tokens
// (taskOf); the start side scores memory entries and old log sections against them (selectMemory).
//
// An item matches when the task names its feature, holds every word of one of its `for` phrases, or
// shares enough words with it. Rare words count more than words every item has. A `not` phrase, another
// engine or another platform rules it out. Only items near the best score stay, MAX_MATCHED at most.
export const TASK_WORDS = 40;
export const PROMPT_SCAN = 3000;
export const MAX_MATCHED = 8;
const NEAR_BEST = 0.35;
const PLATFORMS = ["android", "ios", "web", "desktop"];

const STOP = new Set(
  `the and for with that this from are was were has have had not but you your our its can will all any
  into onto out over under than then them they their there here when where which while who what how why
  should would could must may might also only just more most less very each every some such own same
  use uses used using make makes made need needs want wants get gets set sets add adds new now one two
  first next last before after between about above below per via see read write run keep let please
  done work works task tasks file files line lines section project game games player players role impl
  architect feature brief none reviewer agent agents return report check follow start step steps
  update change changes create build current existing like look looks good well still been being does
  did don yes instead because without within both other another these those md json mjs playdreams`
    .split(/\s+/)
    .filter(Boolean),
);

/** A light English stem, so button/buttons and place/placed/placing meet. Other scripts pass as is. */
export function stem(w) {
  if (!/^[a-z]+$/.test(w) || w.length < 4) return w;
  let s = w.replace(/ies$/, "y").replace(/(ss|sh|ch|x|z)es$/, "$1");
  if (/[^s]s$/.test(s) && !/(us|is)$/.test(s)) s = s.slice(0, -1);
  const cut = s.replace(/(ing|ed|ly)$/, "");
  if (cut !== s && cut.length >= 3 && /[aeiouy]/.test(cut))
    s = cut.replace(/([^aeiouls])\1$/, "$1");
  return s.length > 4 ? s.replace(/e$/, "") : s;
}

/** Every meaningful stem of `text`, in order, repeats included. */
export function terms(text) {
  const out = [];
  const words = String(text ?? "")
    .normalize("NFKC")
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  for (const w of words ?? []) {
    if (/^\d+$/.test(w) || STOP.has(w) || w.length < (/^[a-z0-9]+$/.test(w) ? 3 : 2)) continue;
    out.push(stem(w));
  }
  return out;
}

/**
 * The task of a dispatch or prompt as an array of words, most telling first; [] when it has none
 * (a studio listener waits for messages: it has no task yet).
 */
export function taskOf({ description = "", prompt = "" } = {}) {
  const full = String(prompt ?? "");
  if (/^STUDIO-LISTENER/m.test(full)) return [];
  const tokens = [];
  for (const m of full.matchAll(/^FEATURE:[ \t]*(.+)$/gm))
    for (const id of m[1].split(/[\s,]+/))
      if (/^[A-Za-z0-9][\w-]{0,63}$/.test(id) && id !== "none") tokens.push(`feature:${id}`);
  const text = full
    .replace(/^```[\s\S]*?^```/gm, "")
    .replace(/^(?:ROLE|BRIEF|FEATURE|AUTHORED-BY|MODEL|EFFORT)\b.*$/gm, "")
    .slice(0, PROMPT_SCAN);
  const weight = new Map();
  const count = (list, w) => {
    for (const t of list) weight.set(t, (weight.get(t) ?? 0) + w);
  };
  count(terms(description), 3);
  count(terms(text), 1);
  const lower = `${description}\n${text}`.toLowerCase();
  for (const p of PLATFORMS) if (new RegExp(`\\b${p}\\b`).test(lower)) tokens.push(`platform:${p}`);
  const words = [...weight].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  return [...new Set([...tokens, ...words])].slice(0, TASK_WORDS);
}

const uniq = (list) => [...new Set(list)];
const holds = (task, phrase) => {
  const t = terms(phrase);
  return t.length > 0 && t.every((w) => task.has(w));
};

/** true when the item's own scope rules it out for this task and engine. */
export function ruledOut(where = {}, task, engine) {
  if (where.engine && engine && where.engine !== "any" && where.engine !== engine) return true;
  if ((where.not ?? []).some((p) => holds(task, p))) return true;
  const asked = PLATFORMS.filter((p) => task.has(`platform:${p}`));
  const own = where.platforms ?? [];
  return own.length > 0 && asked.length > 0 && !own.some((p) => asked.includes(p));
}

/** No subject and no feature: it belongs to every task of its role. */
export const isGeneral = (e) => !e.where?.for?.length && !e.where?.feature;

/**
 * `{ matched, general }`. `items` are `{ ref, title, body: [words], where, proven }` (title is text,
 * body the item's further words). Without a task only general proven items come back, newest first.
 */
export function selectMemory(items, taskWords = [], { engine = null, max = MAX_MATCHED } = {}) {
  const task = new Set(taskWords);
  const live = items.filter((i) => !ruledOut(i.where, task, engine));
  const docs = live.map((i) => ({
    i,
    title: uniq([...terms(i.title), ...(i.where?.for ?? []).flatMap(terms)]),
    body: uniq(i.body ?? []),
  }));
  const df = new Map();
  for (const d of docs)
    for (const w of new Set([...d.title, ...d.body])) df.set(w, (df.get(w) ?? 0) + 1);
  const rarity = (w) => Math.log(1 + (docs.length + 1) / df.get(w));
  const sum = (list) => list.reduce((n, w) => n + rarity(w), 0);
  const scored = [];
  for (const d of docs) {
    const inTitle = d.title.filter((w) => task.has(w));
    const inBody = d.body.filter((w) => task.has(w) && !inTitle.includes(w));
    const feature = d.i.where?.feature && task.has(`feature:${d.i.where.feature}`);
    const subject = (d.i.where?.for ?? []).some((p) => holds(task, p));
    const words = inTitle.length >= 2 || (inTitle.length === 1 && inBody.length >= 2);
    if (!feature && !subject && !words && inBody.length < 5) continue;
    const named = (feature ? 12 : 0) + (subject ? 6 : 0);
    const score = named + 2 * sum(inTitle) + 0.6 * sum(inBody);
    scored.push({ item: d.i, score, named: named > 0 });
  }
  const best = Math.max(0, ...scored.map((s) => s.score));
  const matched = scored
    .filter((s) => s.named || s.score >= best * NEAR_BEST)
    .sort((a, b) => Number(b.item.proven) - Number(a.item.proven) || b.score - a.score)
    .slice(0, max)
    .map((s) => s.item);
  const general = live.filter((i) => i.proven && isGeneral(i) && !matched.includes(i)).reverse();
  return { matched, general };
}
