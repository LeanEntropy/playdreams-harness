#!/usr/bin/env node
// jen-wildcard — draw far-domain "wildcard" reference cards for the Widen step of the inspiration
// protocol. A model asked for something random averages; this samples a curated corpus with a
// seeded RNG and enforces spread: no facet value repeats within a draw, and no two cards share a
// domain cluster. The seed is printed so a draw replays exactly (jen-inspiration-check re-draws it).
//   node .playdreams/scripts/jen-wildcard.mjs --count 4 [--seed N] [--facets domain,strategy|all] [--json]
//   node .playdreams/scripts/jen-wildcard.mjs --list
// Ported from scenario-labs/skills skills/scenario-inspiration/scripts/wildcard.py (MIT, (c) 2026
// Scenario). The RNG is mulberry32, not Python's: seeds replay within this tool only.
import "./lib/script-run.mjs";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { report, verdict } from "./verdict.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CORPUS = JSON.parse(readFileSync(join(HERE, "jen-wildcard-corpus.json"), "utf8"));
export const FACET_ORDER = [
  "domain",
  "strategy",
  "constraint",
  "light",
  "palette",
  "material",
  "technique",
  "camera",
  "mood",
];
export const DEFAULT_FACETS = ["domain", "strategy", "constraint", "light", "palette", "technique"];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sample(rng, list, k) {
  const a = [...list];
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rng() * (a.length - i));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, k);
}

export function capacity(facet, corpus = CORPUS) {
  return facet === "domain"
    ? Object.keys(corpus.domainClusters).length
    : corpus.pools[facet].length;
}

export function draw(count, facets, seed, corpus = CORPUS) {
  if (!Number.isInteger(count) || count < 1) throw new Error("count must be at least 1");
  if (!facets.length) throw new Error("at least one facet is required");
  const unknown = facets.filter((f) => f !== "domain" && !corpus.pools[f]);
  if (unknown.length) throw new Error(`unknown facet(s): ${unknown.sort().join(", ")}`);
  for (const f of facets)
    if (count > capacity(f, corpus))
      throw new Error(
        `count ${count} exceeds what facet '${f}' can spread over (${capacity(f, corpus)})`,
      );
  const rng = mulberry32(seed);
  const cols = {};
  for (const f of FACET_ORDER.filter((x) => facets.includes(x))) {
    if (f !== "domain") {
      cols[f] = sample(rng, corpus.pools[f], count);
      continue;
    }
    cols.cluster = sample(rng, Object.keys(corpus.domainClusters).sort(), count);
    cols.domain = cols.cluster.map((c) => {
      const pool = corpus.domainClusters[c];
      return pool[Math.floor(rng() * pool.length)];
    });
  }
  return Array.from({ length: count }, (_, i) => {
    const card = { label: i < 26 ? String.fromCharCode(65 + i) : String(i + 1) };
    if (cols.domain) Object.assign(card, { domain: cols.domain[i], cluster: cols.cluster[i] });
    for (const f of FACET_ORDER) if (f !== "domain" && cols[f]) card[f] = cols[f][i];
    return card;
  });
}

function render(cards, seed) {
  const lines = [`seed: ${seed}  (re-draw this exact set with --seed ${seed})`, ""];
  for (const c of cards) {
    lines.push(c.domain ? `${c.label}. ${c.domain}  [${c.cluster}]` : c.label);
    for (const f of FACET_ORDER)
      if (f !== "domain" && c[f]) lines.push(`   ${f.padEnd(10)} ${c[f]}`);
    lines.push("");
  }
  return lines.join("\n");
}

function main(argv) {
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  if (argv.includes("--list")) {
    for (const f of FACET_ORDER) console.log(`${f.padEnd(11)} ${capacity(f)}`);
    console.log(`default facets: ${DEFAULT_FACETS.join(",")}`);
    return 0;
  }
  const raw = flag("--facets") ?? DEFAULT_FACETS.join(",");
  const facets =
    raw === "all"
      ? [...FACET_ORDER]
      : raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  const seed = flag("--seed") !== undefined ? Number(flag("--seed")) : randomInt(2 ** 31);
  const count = Number(flag("--count") ?? 4);
  try {
    if (!Number.isInteger(seed) || seed < 0)
      throw new Error("--seed must be a non-negative integer");
    const cards = draw(count, facets, seed);
    console.log(
      argv.includes("--json")
        ? JSON.stringify({ seed, facets, cards }, null, 2)
        : render(cards, seed),
    );
    return 0;
  } catch (e) {
    return report("jen-wildcard", verdict({ status: "fail", unit: "card(s)", reason: e.message }));
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
