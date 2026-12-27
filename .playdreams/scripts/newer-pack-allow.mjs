#!/usr/bin/env node
// newer-pack-allow: the USER allows one release file whose game pack is too new for the harness to read
// ("not checked"). Nothing else can be allowed here: a readable pack with unapproved art, a damaged pack
// and a missing file are refused. It goes into the release record under the file's sha256 as
// "not checked, allowed by the user", so another build needs a new yes (lib/newer-pack.mjs).
//
//   ! node .playdreams/scripts/newer-pack-allow.mjs record-unverified --artifact <file> --reason "<reason>"
//
// The user types it with the `!` prefix; hooks/self-unlock-guard.mjs denies it to the agent.
import "./lib/script-run.mjs";
import "./lib/help-gate.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ALLOWED } from "./lib/newer-pack.mjs";
import { repoRoot } from "./paths.mjs";
import { placeholderVerdict } from "./placeholder-verify.mjs";
import {
  appendMerged,
  latestRecordFor,
  readRecords,
  sha256File,
} from "./release-verify-record.mjs";
import { report, verdict } from "./verdict.mjs";

const USAGE =
  'usage: newer-pack-allow.mjs record-unverified --artifact <file> --reason "<reason>" (only the user runs it)';

// A Windows .zip holds the pack as one of its files, so its answer is the one export-windows.mjs recorded
// for exactly this .zip; every other file is read again here.
function isUnread(file, hash, root) {
  if (/\.zip$/i.test(file)) {
    const gate = latestRecordFor(readRecords(root), hash)?.placeholderGate;
    return gate?.binding === "unreadable";
  }
  return placeholderVerdict({ artifactPath: file, projectRoot: root }).notChecked === true;
}

/** Record the user's yes for this one file. { ok, message }. */
export function recordUnverifiedPack({ file, reason, root, now = () => new Date() }) {
  const no = (message) => ({ ok: false, message });
  const words = typeof reason === "string" && !reason.startsWith("--") ? reason.trim() : "";
  if (!file || !words) return no(USAGE);
  let artifactHash;
  try {
    artifactHash = sha256File(file);
  } catch (e) {
    return no(`can't read ${file}: ${e?.message ?? e}`);
  }
  if (!isUnread(file, artifactHash, root))
    return no(
      "nothing recorded: this file was not found to hold a pack that is too new to read, and only that can be allowed here",
    );
  const unreadPack = { status: ALLOWED, artifactHash, reason: words, at: now().toISOString() };
  appendMerged(artifactHash, { unreadPack }, { root });
  return {
    ok: true,
    message: `${ALLOWED}: ${file} (${artifactHash}). It covers this exact file; a rebuild with other bytes needs a new yes.`,
  };
}

/** The command line → a verdict: recorded (pass) or refused (fail). */
export function run(argv, root) {
  const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const file = flag("--artifact");
  const r =
    argv[0] === "record-unverified"
      ? recordUnverifiedPack({ file: file && path.resolve(file), reason: flag("--reason"), root })
      : { ok: false, message: USAGE };
  const count = { of: 1, unit: "file(s) allowed" };
  return r.ok
    ? verdict({ status: "pass", checked: 1, ...count, detail: r.message })
    : verdict({ status: "fail", checked: 0, ...count, reason: r.message });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(report("newer-pack-allow", run(process.argv.slice(2), repoRoot(import.meta.url))));
