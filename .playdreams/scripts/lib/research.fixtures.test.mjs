// Shared fixtures for the research-note and field-finding tests (no tests here): a note's text,
// and writing one into a project's research directory.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** A note's text: the §13 header (override any field; null drops it) and a body. */
export const NOTE = (over = {}) => {
  const h = {
    question: "How short should a store-page video be for casual mobile games?",
    summary: "Under thirty seconds; drop-off before the core loop shows hurts conversion.",
    class: "market",
    accessed: "2026-10-01",
    sources: [
      "https://www.gdconf.com/report-2026 | GDC State of the Industry 2026 | 2026-10-01",
      "https://developer.android.com/distribute/best-practices/launch/store-listing | Store listing best practices | 2026-10-01",
    ],
    finding:
      "Store listing video under 30 s converts better for casual mobile titles, because viewers drop off before the first tap. [src=1,2]",
    body: "Body text that never leaves the project.",
    ...over,
  };
  const lines = ["question", "summary", "class", "accessed", "engineVersion"]
    .filter((k) => h[k] != null)
    .map((k) => `${k}: ${h[k]}`);
  lines.push("sources:", ...h.sources.map((s) => `- ${s}`));
  if (h.finding != null) lines.push(`finding: ${h.finding}`);
  return `${lines.join("\n")}\n\n${h.body}\n`;
};

/** Write note `slug` for `role` into `root`; returns its project-relative path. */
export function writeNote(root, role, slug, text) {
  const rel = `.playdreams/var/${role}/research/${slug}.md`;
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
  return rel;
}
