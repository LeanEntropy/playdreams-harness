#!/usr/bin/env node
// characters-inspect-publish — verify a published Character Studio export folder offline.
//   node .playdreams/scripts/characters-inspect-publish.mjs <exportDir>
// Reads <exportDir>/manifest.json (schema v1 or v2) and checks every digest it names: each
// character GLB, and in v2 every item GLB under items/, face clip and eye atlas. Digest-named files
// that do not match their name are conflicts; files the manifest names but that are not on disk are
// missing. Stop writers first. Read-only: it never writes. Exit: pass (all verified), fail
// (conflict, missing file or invalid manifest), absent (no folder or no manifest.json).
import "./lib/script-run.mjs";
import { existsSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectPublish } from "../studio-plugins/characters/server/inspect-publish.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "characters-inspect-publish";
const UNIT = "published file(s)";

/** Map an inspectPublish report to a verdict. */
export function toVerdict(r) {
  const ok = r.models.length + r.assets.length;
  const bad = [...r.conflicts.map((p) => `conflict ${p}`), ...r.missing.map((p) => `missing ${p}`)];
  const of = ok + r.conflicts.length + r.missing.length;
  if (bad.length)
    return verdict({
      status: "fail",
      checked: of,
      of,
      unit: UNIT,
      reason: bad.slice(0, 8).join("; "),
    });
  if (!ok) return unverifiable("the manifest names no published file");
  return verdict({
    status: "pass",
    checked: ok,
    of,
    unit: UNIT,
    detail: `${r.temporary.length} staging file(s)`,
  });
}

export async function main(
  argv = process.argv.slice(2),
  { cwd = process.cwd(), io = console } = {},
) {
  if (argv.length !== 1 || argv[0].startsWith("-"))
    return report(TOOL, verdict({ status: "fail", reason: "usage: <exportDir>" }), io);
  const root = resolve(cwd, argv[0]);
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return report(TOOL, absent(`no export folder at ${root}`), io);
  if (!existsSync(join(root, "manifest.json")))
    return report(TOOL, absent(`no manifest.json in ${root}`), io);
  let r;
  try {
    r = await inspectPublish(root);
  } catch {
    const reason =
      "cannot read the export: check the folder, file access and the canonical manifest";
    return report(TOOL, verdict({ status: "fail", reason }), io);
  }
  for (const p of r.conflicts) io.error(`conflict: ${p}`);
  for (const p of r.missing) io.error(`missing: ${p}`);
  return report(TOOL, toVerdict(r), io);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) process.exitCode = await main();
