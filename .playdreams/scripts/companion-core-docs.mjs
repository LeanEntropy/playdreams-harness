// companion-core-docs — surface the agents' CANONICAL contract files in the Companion as read-only,
// always-current pages (regenerated from the source on every build, so they never go stale):
//   AGENT CORE  — Jen: Art Ethos + Art Direction · Civi: Game Pillars + Design Log (pinned + badged
//                 under their agent in a special colour).
//   GAME DESIGN — the GDD + every docs/features/*.md, plus a hub page that links them all (its own
//                 sidebar section + a home-page strip, so the design docs are always viewable).
// These live OUTSIDE the companion dir (docs/, .playdreams/var/...), so this module derives the project
// root from the companion dir and reads them. Pure-ish (fsLike injectable) + node:test-covered.
import nodeFs from "node:fs";
import { join } from "node:path";
import { safeSlug } from "./companion-page.mjs";
import {
  ART_DIRECTION,
  ART_ETHOS_CANONICAL,
  ART_ETHOS_OVERRIDE,
  COMPANION_DIR,
  DESIGN_LOG,
  GAME_PILLARS,
} from "./paths.mjs";

// The project root = the companion dir with its known COMPANION_DIR suffix stripped. Handles the bare
// RELATIVE default the CLI passes (".playdreams/var/companion" -> ".") as well as absolute paths. null
// if the dir isn't a companion tree (tests may pass an arbitrary dir).
export function projectRootOf(dir) {
  const norm = String(dir).replaceAll("\\", "/").replace(/\/+$/, "");
  const comp = COMPANION_DIR.replaceAll("\\", "/");
  if (norm === comp) return ".";
  const suffix = "/" + comp;
  return norm.endsWith(suffix) ? norm.slice(0, -suffix.length) : null;
}

function readFirst(fsLike, root, rels) {
  for (const rel of rels) {
    const p = join(root, rel);
    try {
      if (fsLike.existsSync(p))
        return { content: fsLike.readFileSync(p, "utf8"), mtime: fsLike.statSync(p).mtime };
    } catch {
      /* unreadable — try next */
    }
  }
  return null;
}

const mdBlock = (content) => [{ type: "document", md: String(content) }];
// JSON -> a fenced code block inside a high-contrast document surface (pretty-printed when parseable).
function jsonBlock(raw) {
  let pretty = String(raw);
  try {
    pretty = JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    /* keep raw */
  }
  return [{ type: "document", md: "```json\n" + pretty + "\n```" }];
}
const isoOf = (mtime) => {
  try {
    return mtime.toISOString();
  } catch {
    return "";
  }
};

// AGENT CORE specs (owner + the canonical file(s), first existing wins).
const CORE = [
  {
    author: "jen",
    title: "Art Ethos",
    slug: "core-art-ethos",
    rels: [ART_ETHOS_OVERRIDE, ART_ETHOS_CANONICAL],
    kind: "md",
  },
  {
    author: "jen",
    title: "Art Direction",
    slug: "core-art-direction",
    rels: [ART_DIRECTION],
    kind: "json",
  },
  {
    author: "civi",
    title: "Game Pillars",
    slug: "core-game-pillars",
    rels: [GAME_PILLARS],
    kind: "json",
  },
  { author: "civi", title: "Design Log", slug: "core-design-log", rels: [DESIGN_LOG], kind: "md" },
];

function synth({
  kind,
  slug,
  title,
  author,
  content,
  mtime,
  blocks,
  coreLabel,
  hub = false,
  pinned,
  navHidden = false,
}) {
  const updatedAt = isoOf(mtime);
  return {
    entry: {
      kind,
      id: slug,
      title,
      author,
      status: "info",
      href: `${slug}.html`,
      core: kind === "core",
      pinned: pinned ?? (kind === "core" || hub),
      coreLabel,
      hub,
      navHidden,
      updatedAt,
      date: updatedAt.slice(0, 10),
      group: "",
      thumbs: [],
      summary: "",
    },
    page: {
      slug,
      title,
      author,
      status: "info",
      updatedAt,
      readonly: true,
      blocks: blocks ?? (kind && content),
    },
  };
}

export function coreDocs(root, fsLike = nodeFs) {
  const out = [];
  for (const spec of CORE) {
    const f = readFirst(fsLike, root, spec.rels);
    if (!f) continue;
    out.push(
      synth({
        kind: "core",
        slug: spec.slug,
        title: spec.title,
        author: spec.author,
        mtime: f.mtime,
        blocks: spec.kind === "json" ? jsonBlock(f.content) : mdBlock(f.content),
        coreLabel: "AGENT CORE",
      }),
    );
  }
  return out;
}

const titleize = (s) =>
  s
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
const DESIGN_AUTHOR = "Game Design";

// A feature doc's REAL title is its own first H1 (e.g. "F-BOARD — Core Matching
// Board…") — far more recognizable than the filename. Returns { title, body }; the
// leading H1 is stripped from the body since the page-head already shows it (so the
// page BEGINS with the feature name, then everything else).
function featureTitleAndBody(content, name) {
  const src = String(content ?? "");
  const m = src.match(/^[^\S\n]*#[^\S\n]+(.+?)[^\S\n]*$/m);
  if (m) {
    const body = src.slice(0, m.index) + src.slice(m.index + m[0].length).replace(/^\n/, "");
    return { title: m[1].trim(), body: body.replace(/^\s*\n/, "") };
  }
  return { title: titleize(name), body: src };
}

export function designDocs(root, fsLike = nodeFs) {
  const out = [];

  // The GDD: a top-level nav entry.
  const gdd = readFirst(fsLike, root, ["docs/GDD.md"]);
  if (gdd)
    out.push(
      synth({
        kind: "design",
        slug: "gdd",
        title: "GDD",
        author: DESIGN_AUTHOR,
        mtime: gdd.mtime,
        blocks: mdBlock(gdd.content),
        coreLabel: "GAME DESIGN",
        pinned: true,
      }),
    );

  // Feature docs: each becomes a navHidden page (titled by its own H1, name-first),
  // reached through the single "Features Docs" INDEX entry below — never dumped into
  // the sidebar one-by-one.
  const featDir = join(root, "docs", "features");
  let feats = [];
  try {
    if (fsLike.existsSync(featDir))
      feats = fsLike
        .readdirSync(featDir)
        .filter((f) => f.endsWith(".md"))
        .sort();
  } catch {
    /* none */
  }
  const links = []; // { title, slug } for the index, full titles preserved
  let latestFeat = null;
  for (const f of feats) {
    const name = f.replace(/\.md$/i, "");
    const slug = `feature-${safeSlug(name)}`;
    const file = readFirst(fsLike, root, [`docs/features/${f}`]);
    if (!file) continue;
    const { title, body } = featureTitleAndBody(file.content, name);
    links.push({ title, slug });
    if (!latestFeat || file.mtime > latestFeat) latestFeat = file.mtime;
    out.push(
      synth({
        kind: "design",
        slug,
        title,
        author: DESIGN_AUTHOR,
        mtime: file.mtime,
        blocks: mdBlock(body),
        coreLabel: "GAME DESIGN",
        navHidden: true,
      }),
    );
  }

  // The Features Docs INDEX: a single nav entry listing EVERY feature with its FULL
  // title (markdown links don't truncate), so the reader knows what each opens.
  if (links.length) {
    const list = links.map((l) => `- [${l.title}](${l.slug}.html)`).join("\n");
    out.push(
      synth({
        kind: "design",
        slug: "features",
        title: "Features Docs",
        author: DESIGN_AUTHOR,
        mtime: latestFeat,
        pinned: true,
        blocks: [
          {
            type: "document",
            md: `# Features Docs\n\nEvery feature design doc — always current. Click a title to open:\n\n${list}`,
          },
        ],
        coreLabel: "GAME DESIGN",
      }),
    );
  }
  return out;
}

// Convenience: every synthesized core + design doc for a project root.
export function coreAndDesignDocs(root, fsLike = nodeFs) {
  return [...coreDocs(root, fsLike), ...designDocs(root, fsLike)];
}
