#!/usr/bin/env node
// jen-inspiration-check — validate one inspiration-protocol record (Prime -> Widen -> Choose) before
// its directions are presented: schema-valid, reflexes named and ruled out, 2 to 5 mutually distinct
// directions each stating what it gives up and who it wins for, at least one discard shown, and a
// wildcard draw that REPLAYS from its seed (an invented draw fails). The orchestrator runs it before
// presenting Gate A: --surface art-direction checks the newest art-direction record. Directions that
// cite references must list the visuals examined (visualSources: existing image/frame paths, relative
// to --root, default cwd) or the user's explicit text-only words — the doctrine's research rule.
// A record may cite per-screen pattern specs (patternSpecs); each must pass pattern-check.mjs screen.
//   node .playdreams/scripts/jen-inspiration-check.mjs <record.json> [--root <dir>]
//   node .playdreams/scripts/jen-inspiration-check.mjs --surface art-direction [--root <dir>]
// Protocol from scenario-labs/skills skills/scenario-inspiration (MIT, (c) 2026 Scenario).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { draw } from "./jen-wildcard.mjs";
import { checkPatternSpec, PATTERN_SCHEMA_PATH } from "./pattern-check.mjs";
import { absent, report, verdict } from "./verdict.mjs";
import { validateNode } from "./vfx-validate.mjs";

export const INSPIRATION_DIR = ".playdreams/var/jen/inspiration";
const SCHEMA_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "ui-schemas",
  "inspiration-schema.json",
);
const norm = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

function checkPrime(p, errors) {
  if (!p.locked.length) errors.push("prime.locked: name at least one constraint that cannot move");
  for (const k of ["open", "hit", "reflex", "secondReflex"])
    if (!norm(p[k])) errors.push(`prime.${k}: must not be empty`);
  if (norm(p.reflex) && norm(p.reflex) === norm(p.secondReflex))
    errors.push(
      "prime.secondReflex: must differ from the reflex (name the merely-avoiding answer)",
    );
}

function checkWildcard(w, errors) {
  if (!w.cards.length) {
    errors.push("widen.wildcard.cards: draw at least one card (jen-wildcard.mjs)");
    return;
  }
  let replay = null;
  try {
    replay = draw(w.cards.length, w.facets, w.seed);
  } catch (e) {
    errors.push(`widen.wildcard: ${e.message}`);
    return;
  }
  if (JSON.stringify(replay) !== JSON.stringify(w.cards))
    errors.push(
      `widen.wildcard.cards: does not replay from seed ${w.seed} with facets ${w.facets.join(",")}`,
    );
}

function checkChoose(c, prime, errors) {
  const ds = c.directions;
  if (ds.length < 2 || ds.length > 5)
    errors.push(`choose.directions: 2 to 5 directions, got ${ds.length}`);
  const reflexes = new Set([norm(prime.reflex), norm(prime.secondReflex)]);
  for (const key of ["title", "position"]) {
    const seen = new Set();
    for (const d of ds) {
      if (seen.has(norm(d[key]))) errors.push(`choose.directions: duplicate ${key} "${d[key]}"`);
      seen.add(norm(d[key]));
    }
  }
  for (const d of ds) {
    if (reflexes.has(norm(d.title)))
      errors.push(`choose.directions: "${d.title}" is a named reflex`);
    for (const k of ["intent", "winsFor", "failsWhen", "givesUp"])
      if (!norm(d[k])) errors.push(`choose.directions["${d.title}"].${k}: must not be empty`);
  }
  if (!norm(c.axis)) errors.push("choose.axis: name the axis the directions sit on");
  if (!c.discards.length) errors.push("choose.discards: show at least one discard and why");
  if (!norm(c.escapeHatch)) errors.push("choose.escapeHatch: must not be empty");
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

// Research rule (doctrine § MCP consultation): directions that cite outside references must name the
// visuals actually examined — existing image/frame files — or carry the user's explicit text-only words.
function checkVisualSources(record, root, fsLike, errors) {
  const cites = record.choose.directions.some((d) => (d.references ?? []).some((r) => norm(r)));
  if (!cites) return;
  const vs = record.visualSources ?? {};
  if (norm(vs.textOnlyApprovedByUser)) return;
  const examined = vs.examined ?? [];
  if (!examined.length) {
    errors.push(
      "visualSources.examined: directions cite references but no examined visual is listed — open the " +
        "reference images or video frames and list their paths; none reachable → stop and tell the user " +
        "(text-only needs the user's explicit words in visualSources.textOnlyApprovedByUser)",
    );
    return;
  }
  for (const e of examined) {
    if (!IMAGE_EXT.test(e.path))
      errors.push(`visualSources.examined: "${e.path}" is not an image or frame file`);
    else if (!fsLike.existsSync(isAbsolute(e.path) ? e.path : join(root, e.path)))
      errors.push(`visualSources.examined: "${e.path}" does not exist under ${root}`);
  }
}

// A record may cite per-screen UI pattern specs (pattern-check.mjs screen). Each cited spec must
// exist under the project root and pass, so a Gate A stamp never rests on a broken spec. An
// unreadable schema (e.g. an install that did not ship it) is a reported error, never a throw.
function checkPatternSpecs(record, root, fsLike, errors, schemaPath) {
  const cited = record.patternSpecs ?? [];
  if (!cited.length) return;
  let schema = null;
  try {
    schema = JSON.parse(nodeFs.readFileSync(schemaPath, "utf8"));
  } catch (e) {
    errors.push(`patternSpecs: cannot read the pattern schema ${schemaPath} (${e.message})`);
    return;
  }
  const base = resolve(root);
  for (const rel of cited) {
    const p = resolve(base, rel);
    const up = relative(base, p);
    if (/^\.\.(?:[\\/]|$)/.test(up) || isAbsolute(up)) {
      errors.push(`patternSpecs: "${rel}" is outside the project root ${base}`);
      continue;
    }
    if (!fsLike.existsSync(p)) {
      errors.push(`patternSpecs: "${rel}" does not exist under ${root}`);
      continue;
    }
    let spec = null;
    try {
      spec = JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch (e) {
      errors.push(`patternSpecs: "${rel}" is not JSON (${e.message})`);
      continue;
    }
    for (const e of checkPatternSpec(spec, schema, { root, fsLike }))
      errors.push(`patternSpecs: "${rel}": ${e}`);
  }
}

export function checkRecord(
  record,
  schema,
  { root = process.cwd(), fsLike = nodeFs, patternSchemaPath = PATTERN_SCHEMA_PATH } = {},
) {
  const errors = validateNode(record, schema, schema, "", []);
  if (errors.length) return errors;
  checkPrime(record.prime, errors);
  checkWildcard(record.widen.wildcard, errors);
  checkChoose(record.choose, record.prime, errors);
  checkVisualSources(record, root, fsLike, errors);
  checkPatternSpecs(record, root, fsLike, errors, patternSchemaPath);
  if (record.pick) {
    const titles = new Set([...record.choose.directions.map((d) => norm(d.title)), "escape hatch"]);
    if (!titles.has(norm(record.pick.title)))
      errors.push(
        `pick.title: "${record.pick.title}" is not one of the directions or "escape hatch"`,
      );
  }
  return errors;
}

export function newestRecord(dir, surface, fsLike = nodeFs) {
  if (!fsLike.existsSync(dir)) return null;
  let best = null;
  for (const name of fsLike.readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const p = join(dir, name);
    let rec = null;
    try {
      rec = JSON.parse(fsLike.readFileSync(p, "utf8"));
    } catch {
      continue;
    }
    if (rec?.surface !== surface) continue;
    const t = fsLike.statSync(p).mtimeMs;
    if (!best || t > best.t) best = { p, t };
  }
  return best?.p ?? null;
}

// The newest record for a surface, checked: null when it passes, else the reason it cannot be used.
// scope-state's Gate A stamp calls this (gate-a-inspiration.mjs).
export function surfaceProblem(root, surface, fsLike = nodeFs) {
  const path = newestRecord(join(root, INSPIRATION_DIR), surface, fsLike);
  if (!path)
    return `no inspiration record for surface ${surface} — run the inspiration skill first`;
  let record = null;
  try {
    record = JSON.parse(fsLike.readFileSync(path, "utf8"));
  } catch (e) {
    return `cannot read ${path}: ${e.message}`;
  }
  const errors = checkRecord(record, JSON.parse(nodeFs.readFileSync(SCHEMA_PATH, "utf8")), {
    root,
    fsLike,
  });
  return errors.length ? `${path}: ${errors.join("; ")}` : null;
}

function main(argv) {
  const TOOL = "jen-inspiration-check";
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const surface = flag("--surface");
  const path = surface
    ? newestRecord(join(flag("--root") ?? ".", INSPIRATION_DIR), surface)
    : argv.find((a) => !a.startsWith("--"));
  if (!path)
    return report(
      TOOL,
      absent(
        `no inspiration record${surface ? ` for surface ${surface}` : ""} — run the inspiration skill first`,
      ),
    );
  let record = null;
  try {
    record = JSON.parse(nodeFs.readFileSync(path, "utf8"));
  } catch (e) {
    return report(TOOL, absent(`cannot read ${path}: ${e.message}`));
  }
  const schema = JSON.parse(nodeFs.readFileSync(SCHEMA_PATH, "utf8"));
  const errors = checkRecord(record, schema, { root: flag("--root") ?? process.cwd() });
  const v = errors.length
    ? verdict({
        status: "fail",
        checked: 1,
        of: 1,
        unit: "record(s)",
        subject: path,
        reason: errors.join("; "),
      })
    : verdict({ status: "pass", checked: 1, of: 1, unit: "record(s)", subject: path });
  return report(TOOL, v);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(main(process.argv.slice(2)));
