// `tool-currency.mjs migrate [--finish]` — the user-facing end of the mcp-external migration
// (lib/mcp-external-migrate.mjs): resume an unfinished one (retry a pending install), then finish it
// when the active .mcp.json launches every migrated server with --pkg and a launcher start from
// mcp-external is recorded. `--finish` only finishes; it never installs.
import { finish, readJournal, resume } from "./mcp-external-migrate.mjs";

const lines = (j) => {
  const out = [`[tools] mcp-external migration: ${j.state}`];
  if (j.pendingReason) out.push(`  pending: ${j.pendingReason}`);
  for (const w of j.waiting ?? []) out.push(`  waiting: ${w}`);
  for (const c of j.customized ?? [])
    out.push(`  customized (left on its own launch path, never rewritten): ${c}`);
  for (const p of j.retained ?? []) out.push(`  kept bridged in .playdreams/mcp-servers: ${p}`);
  if (j.pruneNote) out.push(`  note: ${j.pruneNote}`);
  return out;
};

/** Exit code: 0 finished or nothing to do, 2 still waiting/pending, 1 refused. */
export function migrateCommand(root, { args = [], print = console.log } = {}) {
  if (args.includes("--finish")) {
    const f = finish({ root });
    if (f.reason) {
      print(`[tools] ${f.reason}`);
      return 1;
    }
    for (const l of lines(f.journal ?? readJournal(root) ?? {})) print(l);
    return f.ok ? 0 : 2;
  }
  const j = resume({ root, sourceRoot: root });
  if (j.state === "none") {
    print(
      "[tools] nothing to migrate: the external MCP packages are not in .playdreams/mcp-servers.",
    );
    return 0;
  }
  if (j.state === "locked") {
    print(`[tools] another tool update holds the update lock (${j.holder?.holder ?? "?"}).`);
    return 1;
  }
  for (const l of lines(j)) print(l);
  return j.state === "finished" ? 0 : 2;
}
