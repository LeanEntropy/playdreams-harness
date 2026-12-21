#!/usr/bin/env node
// teardown-manifest — the teardown's record of consent and of content.
//
//   node .playdreams/scripts/teardown-manifest.mjs confirm --slug <s> --by "<user>" --verbatim "<answer>"
//   node .playdreams/scripts/teardown-manifest.mjs build   --slug <s> --identity <appId@version>
//        [--source <package file> --source-kind owner-device|owner-file] [--exclude <prefix>[,...]]
//   node .playdreams/scripts/teardown-manifest.mjs check   --slug <s>
//   (--dir <teardown dir> replaces --slug for a teardown kept outside the repo)
//
// confirm  records the USER's research-only confirmation — who, when, and their answer verbatim —
//          in <dir>/manifest.json. The skill obtains it with AskUserQuestion; an agent never
//          confirms on the user's behalf. Nothing else in the workflow runs without it.
// build    hashes every file under <dir>/extract/ (the acquired package, everything unpacked from
//          it, every dump) into the same manifest: sha256 and the git blob id per file, so the
//          leak guard can match both work-tree bytes and staged/tracked blobs.
// check    fails closed unless the confirmation is present.
//
// WHERE. Default <dir> is .playdreams/var/teardown/<slug>/ (gitignored); --dir may point outside
// every repo. Either way classifyLocation() must prove it (git missing = refused). The manifest
// lists the reference's file names, so it lives there too — never in a tracked path. Every
// manifest is registered in the local project record the hooks read (teardown-config.mjs).
// Acquisition: only the owner's own installed copy (owner-device) or a file the owner supplied
// (owner-file). Third-party and store mirrors are not accepted sources.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  classifyLocation,
  ENABLE_HINT,
  MANIFEST_NAME,
  registerManifest,
  researchOnlyProblem,
  slugDir,
  teardownEnabled,
} from "./teardown-config.mjs";
import { gitBlobOid } from "./teardown-leak-core.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

export const SOURCE_KINDS = ["owner-device", "owner-file"];
export const STATEMENT =
  "This teardown is for research only. Nothing extracted from the reference app will be used in production.";

export function walk(root, exclude = []) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, d.name);
      const rel = relative(root, p).replace(/\\/g, "/");
      if (exclude.some((x) => rel === x || rel.startsWith(`${x.replace(/\/$/, "")}/`))) continue;
      if (d.isDirectory()) stack.push(p);
      else if (d.isFile()) out.push(p);
    }
  }
  return out.sort();
}

export function hashEntry(root, p) {
  const buf = readFileSync(p);
  return {
    path: relative(root, p).replace(/\\/g, "/"),
    bytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"),
    oid: gitBlobOid(buf),
  };
}

export function confirmRecord({ by, verbatim, now = new Date() }) {
  return { statement: STATEMENT, confirmedBy: by, confirmedAt: now.toISOString(), verbatim };
}

export function buildManifest({ prev = {}, root, identity, source, sourceKind, exclude = [] }) {
  const files = walk(root, exclude).map((p) => hashEntry(root, p));
  const src = source
    ? {
        kind: sourceKind,
        name: source.split(/[\\/]/).pop(),
        bytes: statSync(source).size,
        sha256: hashEntry(".", source).sha256,
      }
    : prev.source;
  return {
    ...prev,
    version: 2,
    identity,
    root: resolve(root),
    createdAt: new Date().toISOString(),
    excluded: exclude,
    ...(src ? { source: src } : {}),
    files,
  };
}

function arg(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function readManifest(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

export function main(
  argv = process.argv.slice(2),
  io = console,
  { cwd = process.cwd(), exec } = {},
) {
  const TOOL = "teardown-manifest";
  const [cmd] = argv;
  const fail = (reason) => report(TOOL, verdict({ status: "fail", reason }), io);
  if (!["confirm", "build", "check"].includes(cmd)) {
    io.error("usage: teardown-manifest.mjs confirm|build|check (--slug <s> | --dir <dir>) ...");
    return report(TOOL, absent("no subcommand given"), io);
  }
  if (!teardownEnabled(cwd)) {
    io.error(ENABLE_HINT);
    return fail("reference-teardown is disabled for this project");
  }
  let dir;
  try {
    dir = arg(argv, "--dir") ? resolve(arg(argv, "--dir")) : slugDir(cwd, arg(argv, "--slug"));
  } catch (e) {
    return fail(`--slug or --dir is required (${e.message})`);
  }
  const place = classifyLocation(dir, exec ? { exec } : {});
  if (!place.ok) return fail(place.reason);
  const mPath = join(dir, MANIFEST_NAME);
  const prev = readManifest(mPath) ?? {};

  if (cmd === "confirm") {
    const by = arg(argv, "--by");
    const verbatim = arg(argv, "--verbatim");
    if (!by?.trim() || !verbatim?.trim())
      return fail('confirm needs --by "<the user>" and --verbatim "<their answer, word for word>"');
    mkdirSync(join(dir, "extract"), { recursive: true });
    writeFileSync(
      mPath,
      `${JSON.stringify({ version: 2, files: [], ...prev, researchOnly: confirmRecord({ by, verbatim }) }, null, 1)}\n`,
    );
    registerManifest(cwd, mPath);
    io.log(`  recorded the research-only confirmation in ${mPath} (${place.where})`);
    return report(
      TOOL,
      verdict({ status: "pass", checked: 1, of: 1, unit: "confirmation(s)" }),
      io,
    );
  }

  const problem = researchOnlyProblem(prev);
  if (problem) return fail(`${mPath}: ${problem}`);
  if (cmd === "check")
    return report(
      TOOL,
      verdict({
        status: "pass",
        checked: 1,
        of: 1,
        unit: "confirmation(s)",
        detail: `confirmed by ${prev.researchOnly.confirmedBy} at ${prev.researchOnly.confirmedAt}`,
      }),
      io,
    );

  const identity = arg(argv, "--identity");
  const source = arg(argv, "--source");
  const sourceKind = arg(argv, "--source-kind");
  const exclude = (arg(argv, "--exclude") ?? "")
    .split(",")
    .map((s) => s.trim().replace(/\\/g, "/"))
    .filter(Boolean);
  if (!/^[^@\s]+@[^@\s]+$/.test(identity ?? ""))
    return fail(`--identity must be <appId>@<version>, got "${identity ?? ""}"`);
  if (source && !SOURCE_KINDS.includes(sourceKind))
    return fail(
      `--source-kind must be ${SOURCE_KINDS.join(" | ")} (the owner's own copy or a file they supplied; mirrors are not accepted)`,
    );
  if (source && !existsSync(source))
    return report(TOOL, absent(`source package not found: ${source}`), io);
  const root = join(dir, "extract");
  if (!existsSync(root)) return report(TOOL, absent(`extraction root not found: ${root}`), io);
  const m = buildManifest({ prev, root, identity, source, sourceKind, exclude });
  if (m.files.length === 0)
    return report(TOOL, unverifiable(`the extraction root ${root} holds no files`), io);
  writeFileSync(mPath, `${JSON.stringify(m, null, 1)}\n`);
  registerManifest(cwd, mPath);
  io.log(`  wrote ${mPath}`);
  const n = m.files.length;
  return report(
    TOOL,
    verdict({ status: "pass", checked: n, of: n, unit: "file(s) hashed", subject: identity }),
    io,
  );
}

if (isEntrypoint(import.meta.url)) process.exit(main());
