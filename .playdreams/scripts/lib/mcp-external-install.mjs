// mcp-external-install — install()'s two hooks for the project-owned external tree, and the report
// lines both install-into and update-harness print. install() is what update-harness loads from the
// FETCHED source, so the migration runs on the very first update to this release even though the
// project's own updater predates it. Never throws: a migration problem never fails an install.
import nodeFs from "node:fs";
import { migrationProbe } from "../mcp-probe.mjs";
import { EXTERNAL_DIR, LEGACY_DIR, seedExternal } from "./mcp-external.mjs";
import { afterCopy, beforeCopy, legacyPackages, readJournal } from "./mcp-external-migrate.mjs";

const pick = (j) => ({
  state: j?.state ?? "none",
  pendingReason: j?.pendingReason ?? null,
  customized: j?.customized ?? [],
  retained: j?.retained ?? [],
  waiting: j?.waiting ?? [],
  keptExisting: !!j?.keptExisting,
  holder: j?.holder ?? null,
  noop: !!j?.noop,
});

/**
 * Before any managed file is copied: snapshot + seed + install + validate (+ finish when due), then
 * the fresh-install seed when the project has no external tree. `migrate` defaults to on for the
 * real filesystem only (npm needs a real tree); `npm`/`probe` are injectable for tests.
 */
export function externalBeforeCopy({
  fsLike = nodeFs,
  sourceRoot,
  targetRoot,
  dryRun,
  migrate,
  npm,
  probe,
}) {
  let out = { state: "none" };
  try {
    if (dryRun)
      out = {
        state:
          !readJournal(targetRoot, fsLike) && legacyPackages(targetRoot, fsLike).length
            ? "would-migrate"
            : (readJournal(targetRoot, fsLike)?.state ?? "none"),
      };
    else if (migrate ?? fsLike === nodeFs)
      out = pick(
        beforeCopy({
          root: targetRoot,
          sourceRoot,
          fs: fsLike,
          ...(npm ? { npm } : {}),
          probe: probe ?? migrationProbe, // the MCP probe (mcp-probe.mjs) validates the seeded tree
        }),
      );
  } catch (e) {
    out = { state: "error", error: String(e?.message ?? e) };
  }
  try {
    out.seeded = seedExternal({ fsLike, sourceRoot, targetRoot, dryRun });
  } catch {
    out.seeded = [];
  }
  return out;
}

/** After the copy: the legacy-deps bridge into the freshly copied mcp-servers package.json + lock. */
export function externalAfterCopy(before, { fsLike = nodeFs, targetRoot, dryRun, migrate }) {
  if (dryRun || !(migrate ?? fsLike === nodeFs) || !before || before.state === "none")
    return before;
  try {
    const b = afterCopy({ root: targetRoot, fs: fsLike });
    return { ...before, bridged: b.bridged ?? [], conflicts: b.conflicts ?? [] };
  } catch (e) {
    return { ...before, bridgeError: String(e?.message ?? e) };
  }
}

/** The human lines for a report.mcpExternal (prefix "[install]" / "[update]"). */
export function migrationLines(m, prefix = "[update]") {
  if (!m) return [];
  const out = [];
  if (m.seeded?.length)
    out.push(
      `${prefix} seeded ${EXTERNAL_DIR}/ (project-owned external MCP tree): ${m.seeded.join(", ")}`,
    );
  const s = m.state;
  if (s === "would-migrate")
    out.push(
      `${prefix} would move the external MCP packages from ${LEGACY_DIR}/ to ${EXTERNAL_DIR}/ (versions kept)`,
    );
  if (s === "locked")
    out.push(
      `${prefix} mcp-external migration skipped: another update holds the lock (${m.holder?.holder ?? "?"}, pid ${m.holder?.pid ?? "?"})`,
    );
  if (s === "error")
    out.push(
      `${prefix} mcp-external migration error: ${m.error} — nothing was changed by it; run: node .playdreams/scripts/tool-currency.mjs migrate`,
    );
  if (s === "pending")
    out.push(
      `${prefix} mcp-external migration PENDING (${m.pendingReason}). Old launch paths keep working; retry: node .playdreams/scripts/tool-currency.mjs migrate`,
    );
  if (s === "validated")
    out.push(
      `${prefix} external MCP packages now also live in ${EXTERNAL_DIR}/ at your versions. The old ${LEGACY_DIR}/ paths keep working until you adopt .mcp.json.harness-new and restart Claude Code; the migration then finishes on its own (or: tool-currency.mjs migrate --finish).`,
    );
  if (s === "finished" && !m.noop)
    out.push(
      `${prefix} mcp-external migration finished: the external packages run from ${EXTERNAL_DIR}/ only.`,
    );
  if (m.keptExisting)
    out.push(`${prefix} note: kept your existing ${EXTERNAL_DIR}/package.json as-is.`);
  for (const c of m.customized ?? [])
    out.push(
      `${prefix} note: .mcp.json server "${c}" is customized — left on its own launch path, never rewritten.`,
    );
  for (const c of m.conflicts ?? [])
    out.push(
      `${prefix} WARNING: legacy bridge: ${c.key} is ${c.old} in your old tree but ${c.shipped} in this release — after npm ci in ${LEGACY_DIR}/ the old path may not start. Adopt .mcp.json.harness-new.`,
    );
  if (m.bridgeError)
    out.push(
      `${prefix} WARNING: legacy bridge failed (${m.bridgeError}); do not run npm ci in ${LEGACY_DIR}/ before adopting .mcp.json.harness-new.`,
    );
  return out;
}
