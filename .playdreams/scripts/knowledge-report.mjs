#!/usr/bin/env node
// WHICH DOCS ARE ACTUALLY LOAD-BEARING — the offline read of the knowledge-consumption log.
//   node .playdreams/scripts/knowledge-report.mjs [--root <dir>] [--top N]
//
// ADVISORY, and only advisory: this report archives nothing, warns nobody and gates on nothing.
// It answers three questions the harness previously could not answer at all:
//   1. which knowledge files were successfully READ, how often, by how many sessions;
//   2. which were read AGAIN after being edited (the only signal that says an edit helped);
//   3. which exist on disk and have NEVER been read — the dead-doc list, and the point of it all.
// It lives beside telemetry-report.mjs rather than inside it because that file is already ~570
// lines, well past the 300-line ceiling; `telemetry-report.mjs --knowledge` delegates here.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { knowledgeInventory } from "./knowledge-paths.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { table } from "./telemetry-report.mjs";

const isKnowledge = (e) => e?.kind === "knowledge" && typeof e.path === "string";

/**
 * One row per knowledge path seen in the log, most-read first.
 * `reads` counts SUCCESSFUL reads only — an attempt is not a read.
 */
export function knowledgeRows(events) {
  const by = new Map();
  for (const e of events) {
    if (!isKnowledge(e)) continue;
    let r = by.get(e.path);
    if (!r) {
      r = {
        path: e.path,
        kind: "",
        reads: 0,
        failed: 0,
        sessionSet: new Set(),
        lastRead: null,
        changes: 0,
        lastChange: null,
        readTs: [],
      };
      by.set(e.path, r);
    }
    // `kind` is the TELEMETRY kind ("knowledge"); the classifier's kind rides as `docKind`.
    if (e.docKind) r.kind = e.docKind;
    const ts = String(e.ts ?? "");
    if (e.event === "change") {
      r.changes++;
      if (!r.lastChange || ts > r.lastChange) r.lastChange = ts;
    } else if (e.event === "read") {
      if (e.ok === false) {
        r.failed++;
        continue;
      }
      r.reads++;
      r.readTs.push(ts);
      if (e.session) r.sessionSet.add(e.session);
      if (!r.lastRead || ts > r.lastRead) r.lastRead = ts;
    }
  }
  return [...by.values()]
    .map((r) => ({
      path: r.path,
      kind: r.kind,
      reads: r.reads,
      failed: r.failed,
      sessions: r.sessionSet.size,
      lastRead: r.lastRead,
      changes: r.changes,
      lastChange: r.lastChange,
      // THE reuse signal: reads that landed after the most recent recorded edit.
      readsAfterChange: r.lastChange ? r.readTs.filter((t) => t > r.lastChange).length : 0,
    }))
    .sort((a, b) => b.reads - a.reads || a.path.localeCompare(b.path));
}

/** Inventory entries with zero SUCCESSFUL reads — the dead-doc list. */
export function neverRead(inventory, rows) {
  const alive = new Set(rows.filter((r) => r.reads > 0).map((r) => r.path));
  return inventory.filter((e) => !alive.has(e.rel));
}

const day = (ts) => (ts ? String(ts).slice(0, 10) : "-");

export function renderKnowledge(events, inventory, { top = 25 } = {}) {
  const rows = knowledgeRows(events);
  const dead = neverRead(inventory, rows);
  const readRows = rows.filter((r) => r.reads > 0);
  const out = [
    "KNOWLEDGE CONSUMPTION — ADVISORY. Counts successful reads, never a gate.",
    "",
    `read (top ${top} of ${readRows.length} files with at least one successful read)`,
    table(
      ["path", "kind", "reads", "sessions", "last read", "edits", "reads after last edit"],
      readRows
        .slice(0, top)
        .map((r) => [
          r.path,
          r.kind || "-",
          r.reads,
          r.sessions,
          day(r.lastRead),
          r.changes,
          r.lastChange ? r.readsAfterChange : "-",
        ]),
    ),
    "",
    `never read (${dead.length} of ${inventory.length} knowledge files on disk)`,
    table(
      ["path", "kind"],
      dead.slice(0, top).map((d) => [d.rel, d.kind]),
    ),
  ];
  const failed = rows.filter((r) => r.reads === 0 && r.failed > 0);
  if (failed.length)
    out.push(
      "",
      "read ATTEMPTED but never successfully (a path that moved, or a stale pointer)",
      table(
        ["path", "failed attempts"],
        failed.map((r) => [r.path, r.failed]),
      ),
    );
  return out.join("\n");
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n, d) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
  };
  const root = flag("root", HARNESS_ROOT);
  const { readEvents } = await import("./telemetry.mjs");
  const { join } = await import("node:path");
  const { TELEMETRY_LOG } = await import("./paths.mjs");
  console.log(
    renderKnowledge(readEvents(join(root, TELEMETRY_LOG)), knowledgeInventory(root), {
      top: Number(flag("top", 25)) || 25,
    }),
  );
}
