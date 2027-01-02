import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { COMPANION_DIR } from "./decision-companion.mjs";

// Authored Companion PAGES are data, not HTML. A page is a small JSON doc:
//   { slug, title, author, date, summary, status, blocks: [...] }
// stored at <dir>/pages/<slug>.page.json and rendered to <dir>/<slug>.html by
// render-companion-site.mjs (against the one owned stylesheet). This module is
// just the source I/O; Jen, Civi and Dani all author here, partitioned by
// filename (art-* / design-* / growth-* by convention) + the `author` field.
// Dani authors growth-* with author: "dani". Thin on purpose.

const STATUSES = new Set(["review", "approved", "changes", "info"]);

// kebab-case, filesystem-safe; nothing that could escape the pages/ dir.
export function safeSlug(s) {
  return (
    String(s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "untitled"
  );
}

function pagesDir(dir) {
  return join(dir, "pages");
}

// Write (or overwrite) one page's source. Returns the written path. `now`
// injectable for tests; `date` defaults to today (date only, no time).
export function writePage(page, dir = COMPANION_DIR, now = () => new Date().toISOString()) {
  const slug = safeSlug(page.slug ?? page.title);
  const doc = {
    slug,
    title: page.title ?? slug,
    author: page.author ?? "jen",
    date: page.date ?? now().slice(0, 10),
    // Full ISO stamp of THIS write (create or update) — drives minute-level recency
    // (the Recent list + the "updated" stamp on the page), independent of `date`.
    updatedAt: now(),
    summary: page.summary ?? "",
    status: STATUSES.has(page.status) ? page.status : "review",
    blocks: Array.isArray(page.blocks) ? page.blocks : [],
  };
  const d = pagesDir(dir);
  mkdirSync(d, { recursive: true });
  const path = join(d, `${slug}.page.json`);
  writeFileSync(path, JSON.stringify(doc, null, 2) + "\n");
  return path;
}

// Load one page by slug. Missing -> null.
export function loadPage(slug, dir = COMPANION_DIR) {
  const path = join(pagesDir(dir), `${safeSlug(slug)}.page.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

// All pages as an array (unsorted). Missing dir -> [].
export function listPages(dir = COMPANION_DIR) {
  const d = pagesDir(dir);
  if (!existsSync(d)) return [];
  return readdirSync(d)
    .filter((f) => f.endsWith(".page.json"))
    .map((f) => JSON.parse(readFileSync(join(d, f), "utf8")));
}

// CLI: node companion-page.mjs --list [dir]
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  if (process.argv.includes("--list")) {
    const dir = process.argv.find((a, i) => i >= 2 && !a.startsWith("--")) ?? COMPANION_DIR;
    console.log(
      JSON.stringify(
        listPages(dir).map((p) => ({
          slug: p.slug,
          title: p.title,
          author: p.author,
          date: p.date,
          status: p.status,
        })),
        null,
        2,
      ),
    );
  } else {
    console.log("usage: companion-page.mjs --list [dir]");
  }
}
