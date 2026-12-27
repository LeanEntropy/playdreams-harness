// RETIRED TOOLS (M6.6): an MCP tool the harness removed, and the customized agent-facing files that
// still call it. The table is DATA (../retired-tools.json: [{ names, retiredIn, replacement,
// heldBy }]); M9.3 reuses it for renamed tools. An update keeps a customized file byte-identical,
// so the agent would go on calling a tool that no longer exists: the install output names the file.
// Not while an upgrade hold keeps the tool alive (`heldBy`: the manifest groups whose held leads
// still serve it, M6.4 G11). Pure apart from readRetiredTools, which reads the table beside this
// module (loaded from the update's source, so it is the version being installed).
import nodeFs from "node:fs";
import { fileURLToPath } from "node:url";

const TABLE_URL = new URL("../retired-tools.json", import.meta.url);
const norm = (p) => String(p).replaceAll("\\", "/");

/** The table, or [] when it is missing or unreadable. */
export function readRetiredTools({ fs = nodeFs } = {}) {
  try {
    const t = JSON.parse(fs.readFileSync(fileURLToPath(TABLE_URL), "utf8"));
    return Array.isArray(t) ? t.filter((x) => Array.isArray(x?.names) && x.names.length) : [];
  } catch {
    return [];
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whether `text` names the tool in any spelling, as a whole name (not inside a longer identifier). */
export function mentions(text, tool) {
  const alt = tool.names.map(escapeRe).join("|");
  return new RegExp(`(?<![\\w-])(?:${alt})(?![\\w-])`).test(String(text ?? ""));
}

// The agent-facing files: personas, skills, the doctrine, extension files, CLAUDE.md. Never a
// sidecar, never the generated .claude/ projection.
const SCANNED = [
  /^\.playdreams\/(?:.+\/)?personas\/.+\.md$/,
  /^\.playdreams\/(?:.+\/)?skills\/.+\.md$/,
  /^\.playdreams\/harness-doctrine\.md$/,
  /^\.playdreams\/engines\/[^/]+\/doctrine\.md$/,
  /^\.playdreams\/(?:.+\/)?agent-extensions\/.+\.md$/,
  /^CLAUDE\.md$/,
];
export const scanned = (rel) => SCANNED.some((re) => re.test(norm(rel)));

/**
 * One line per active customized file that names a retired tool. report: the install report
 * (customized, customizedManaged, unknownManaged, keptLocal, mergedClean); held: the run's held
 * entries (groupHolds' Map); read(rel): the project's file text or null.
 */
export function retiredToolLines({ report, held, read, table, prefix = "[install]" }) {
  const heldGroups = new Set([...(held?.values() ?? [])].flatMap((h) => h?.groups ?? []));
  const live = table.filter((t) => !(t.heldBy ?? []).some((g) => heldGroups.has(g)));
  if (!live.length) return [];
  const files = new Set(
    [
      "customized",
      "customizedManaged",
      "unknownManaged",
      "keptLocal",
      "alreadyMerged",
      "mergedClean",
    ]
      .flatMap((k) => report?.[k] ?? [])
      .map(norm)
      .filter(scanned),
  );
  const out = [];
  for (const rel of [...files].sort()) {
    const text = read(rel);
    if (text == null) continue;
    for (const t of live)
      if (mentions(text, t))
        out.push(
          `${prefix} retired tool: ${rel} (your version) still names ${t.names[0]}, retired in v${t.retiredIn}. ` +
            `Remove the call: ${t.replacement}.`,
        );
  }
  return out;
}
