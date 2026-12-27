#!/usr/bin/env node
// env-sync — reconcile the gitignored .env against the tracked .env.example across harness
// versions. Detects config keys NEW in .env.example since the user last reconciled and missing
// from .env, appends them (commented, with their explanation) to the END of .env, and reports
// them BY NAME ONLY — values are never read, stored, or printed. Callers: update-harness.mjs
// (apply) and the session-banner hook (checkEnv, read-only). State: envKeysSeen[] in the
// gitignored .playdreams/harness-version.json. Pure helpers are node:test-covered.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { envBannerLines, pdKeyStatus, publisherStatus, runExplain } from "./lib/env-explain.mjs";
import { classOf } from "./lib/env-keys.mjs";
import { HIDDEN_SHARE_KEYS } from "./lib/share-switches.mjs";
import { pdGdkState } from "./migrations/pd-gdk.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export { envBannerLines };

const TEMPLATE = ".env.example";
const ENV = ".env";
const VERSION_FILE = ".playdreams/harness-version.json";
const MANIFEST = ".playdreams/template-manifest.json";

// `KEY=` (active) or `# KEY=` (commented). Anchored at an identifier then `=`.
// COMMENTED requires the '=' to immediately follow the identifier (the file's `# KEY=` convention),
// so prose like `# JDK ... unset = auto-detect` or `# default = auto` is NOT a key.
const ACTIVE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/;
const COMMENTED = /^\s*#\s*([A-Za-z_][A-Za-z0-9_]*)=/;

// Declared key NAMES in a .env file. NAMES ONLY — values are never captured or returned.
// (Deliberately not jen-config's loadEnvFile, which loads values; keeping values out of memory is
// a stronger secret-safety guarantee than trusting callers not to print them.)
export function parseDeclaredKeys(text) {
  const keys = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(ACTIVE); // active assignments only; `# X=` is commented, not declared
    if (m) keys.push(m[1]);
  }
  return keys;
}

// A comment line that's a section divider/banner, not documentation: after stripping leading
// `#`s, the body is empty, all dashes/hashes/space, or wrapped in `--- ... ---`.
export function isBanner(line) {
  const body = String(line)
    .replace(/^\s*#+/, "")
    .trim();
  return body === "" || /^[-#\s]+$/.test(body) || /^---.*---$/.test(body);
}

// Template entries from .env.example: the union of active (`KEY=`) and commented (`# KEY=`)
// assignments. `optional` = was it commented. `comment` = the contiguous comment block directly
// above the key (its documentation), carried into .env. A blank line, a section banner, or another
// assignment terminates the block. First occurrence of a key wins.
export function parseTemplateKeys(text) {
  const lines = String(text).split(/\r?\n/);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    const active = lines[i].match(ACTIVE);
    const commented = !active && lines[i].match(COMMENTED);
    if (!active && !commented) continue;
    const key = (active || commented)[1];
    const doc = [];
    for (let j = i - 1; j >= 0; j--) {
      const prev = lines[j];
      if (prev.trim() === "") break; // blank line ends the block
      if (!prev.trimStart().startsWith("#")) break; // not a comment line
      if (COMMENTED.test(prev)) break; // a different commented assignment
      if (isBanner(prev)) break; // section divider, not doc
      doc.unshift(prev.replace(/\s+$/, ""));
    }
    entries.push({ key, optional: !active, comment: doc.join("\n") });
  }
  const seen = new Set();
  return entries.filter((e) => {
    if (seen.has(e.key)) return false;
    seen.add(e.key);
    return true;
  });
}

// Template entries that are NEW: neither already declared in .env nor previously seen. `declaredKeys`
// and `seen` are arrays of NAMES; returns the full entries (callers need optional/comment to render).
export function computeNewKeys({ templateKeys, declaredKeys = [], seen = [] }) {
  const known = new Set([...declaredKeys, ...seen]);
  return templateKeys.filter((e) => !known.has(e.key));
}

// The block appended to the END of .env for the new keys. Commented template keys append commented
// (`# KEY=`), active ones append active-empty (`KEY=`); each preceded by its carried doc comment.
export function renderAppendBlock(entries, { version = "?", date = "" } = {}) {
  const head = `# --- New in harness v${version}${date ? ` (${date})` : ""} — configure if you want these features ---`;
  const blocks = entries.map(
    (e) => (e.comment ? e.comment + "\n" : "") + (e.optional ? `# ${e.key}=` : `${e.key}=`),
  );
  return ["", head, ...blocks, ""].join("\n");
}

// --- orchestration ---

function readText(fsLike, p) {
  try {
    return fsLike.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}
function readJson(fsLike, p) {
  try {
    return JSON.parse(fsLike.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
const unique = (a) => [...new Set(a)];

// envKeysSeen baseline from the version file. Only an array counts; anything else (absent, or a
// corrupt non-array) reads as "never seeded" so a garbled state file can't explode the spread below.
function readSeen(fsLike, p) {
  const v = readJson(fsLike, p)?.envKeysSeen;
  return Array.isArray(v) ? v : null;
}

// The template's keys on offer: a paused switch (lib/share-switches.mjs HIDDEN_SHARE_KEYS, the
// lessons switch while lesson sharing is off) is never seeded nor reported missing.
const offeredKeys = (text) =>
  parseTemplateKeys(text).filter((e) => !HIDDEN_SHARE_KEYS.includes(e.key));

// Reconcile .env against .env.example under `root`. Appends keys new-vs-seen-and-missing to the END
// of .env (unless dryRun) and returns { appended:[names], seen:[names], priorSeen }. Does NOT write
// harness-version.json — the caller owns that file and persists `seen` (update-harness folds it into
// its single state write). Never throws on a missing/garbled file: returns a clean no-op result.
// Migration default: when there is no recorded `envKeysSeen`, seed the baseline to the full template
// and append nothing — already-installed projects are never flooded with the existing optional surface.
export function reconcileEnv({
  root,
  version = "?",
  fsLike = nodeFs,
  now = new Date(),
  dryRun = false,
} = {}) {
  const J = (rel) => nodePath.join(root, rel);
  const templateText = readText(fsLike, J(TEMPLATE));
  const templateKeys = templateText ? offeredKeys(templateText) : [];
  const templateNames = templateKeys.map((e) => e.key);
  const priorSeen = readSeen(fsLike, J(VERSION_FILE));
  const envText = readText(fsLike, J(ENV));
  const seen = unique([...(priorSeen ?? templateNames), ...templateNames]);

  if (envText === null || priorSeen === null) return { appended: [], seen, priorSeen };

  // A project that declares a publisher file keeps publisher-class keys THERE, never in .env.
  const hasPublisher = /^\s*PUBLISHER_ENV_FILE\s*=\s*\S/m.test(envText);
  const fresh = computeNewKeys({
    templateKeys,
    declaredKeys: parseDeclaredKeys(envText),
    seen: priorSeen,
  }).filter((e) => !(hasPublisher && classOf(e.key) === "publisher"));
  if (fresh.length && !dryRun) {
    const date = now.toISOString().slice(0, 10);
    fsLike.writeFileSync(
      J(ENV),
      envText.replace(/\s*$/, "\n") + renderAppendBlock(fresh, { version, date }),
    );
  }
  return { appended: fresh.map((e) => e.key), seen, priorSeen };
}

// Read-only drift check for the session banner. Returns { newKeys:[names] }. NEVER writes. Quiet when
// the project has never been seeded (no envKeysSeen) — we don't nag until an --apply persists the baseline.
export function checkEnv({ root, fsLike = nodeFs, osEnv = process.env, keyFile } = {}) {
  const J = (rel) => nodePath.join(root, rel);
  const pdKey = pdKeyStatus({ root, osEnv, keyFile }); // no network; a nudge until a key exists
  const pdGdk = pdGdkState(root); // gdkRename, or "pending" while an old GDK entry or dir remains
  const pd = { ...(pdKey ? { pdKey } : {}), ...(pdGdk ? { pdGdk } : {}) };
  const templateText = readText(fsLike, J(TEMPLATE));
  const envText = readText(fsLike, J(ENV));
  const priorSeen = readSeen(fsLike, J(VERSION_FILE));
  // A ZERO-CONFIGURATION PROJECT USED TO REPORT ITSELF FULLY IN SYNC. `{newKeys: []}` is the same
  // answer for "every template key is declared" and for "there is no template, no .env, or no
  // baseline to compare against" — so a project missing the very files this reconciles printed
  // ".env is in sync with .env.example" and exited 0. The banner's contract is unchanged (it reads
  // `newKeys` and stays quiet), but the reason is now carried alongside it so the CLI can refuse.
  const missing = [
    templateText === null && TEMPLATE,
    envText === null && ENV,
    priorSeen === null && `${VERSION_FILE} (no baseline persisted yet — run --apply once)`,
  ].filter(Boolean);
  if (missing.length)
    return {
      newKeys: [],
      comparable: false,
      reason: `nothing to compare: ${missing.join(", ")} not readable — an .env that was never reconciled is not an .env that is in sync`,
      of: 0,
      publisher: publisherStatus(root),
      ...pd,
    };
  const templateKeys = offeredKeys(templateText);
  const fresh = computeNewKeys({
    templateKeys,
    declaredKeys: parseDeclaredKeys(envText),
    seen: priorSeen,
  });
  return {
    newKeys: fresh.map((e) => e.key),
    comparable: true,
    of: templateKeys.length,
    publisher: publisherStatus(root),
    ...pd,
  };
}

// --- CLI ---
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (k) => argv.includes(k);
  const optVal = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : null;
  };
  const root = optVal("--root") || process.cwd();
  if (flag("--help") || flag("-h")) {
    console.log(
      "usage: env-sync.mjs [--check|--apply] [--root <dir>]\n  --check  report new .env.example keys missing from .env (exit 1 if any); writes nothing\n  --apply  append them to .env + persist the baseline (default)\n  --explain [--json]    per-key source layer, class and flags — key NAMES only\n  --verify-publisher    per duplicated key: MATCH / DIFFERS (never values)",
    );
    process.exit(0);
  }
  if (flag("--explain") || flag("--verify-publisher"))
    process.exit(runExplain({ root, json: flag("--json"), verify: flag("--verify-publisher") }));
  if (flag("--check")) {
    const r = checkEnv({ root });
    if (!r.comparable)
      process.exit(
        report("env-sync", unverifiable(r.reason, { of: 0, unit: "config key(s) reconciled" })),
      );
    if (r.of === 0)
      process.exit(
        report(
          "env-sync",
          unverifiable(`${TEMPLATE} declares no config keys — this check compared nothing`, {
            of: 0,
            unit: "config key(s) reconciled",
          }),
        ),
      );
    if (r.newKeys.length) {
      console.log(
        `[env] ${r.newKeys.length} new config key(s) in .env.example not in .env: ${r.newKeys.join(", ")}`,
      );
      process.exit(
        report(
          "env-sync",
          verdict({
            status: "fail",
            checked: r.of - r.newKeys.length,
            of: r.of,
            unit: "config key(s) reconciled",
            reason: `${r.newKeys.length} key(s) in ${TEMPLATE} are not in ${ENV}: ${r.newKeys.join(", ")}`,
          }),
        ),
      );
    }
    process.exit(
      report(
        "env-sync",
        verdict({
          status: "pass",
          checked: r.of,
          of: r.of,
          unit: "config key(s) reconciled",
          detail: `${ENV} declares every key in ${TEMPLATE}`,
        }),
      ),
    );
  }
  const ver =
    readJson(nodeFs, nodePath.join(root, VERSION_FILE))?.version ??
    readJson(nodeFs, nodePath.join(root, MANIFEST))?.templateVersion ??
    "?";
  const res = reconcileEnv({ root, version: ver });
  const vf = nodePath.join(root, VERSION_FILE);
  const cur = readJson(nodeFs, vf) ?? {};
  try {
    nodeFs.writeFileSync(vf, JSON.stringify({ ...cur, envKeysSeen: res.seen }, null, 2) + "\n");
  } catch {
    /* version file dir absent — non-fatal */
  }
  if (res.appended.length)
    console.log(
      `[env] added ${res.appended.length} new key(s) to .env — configure: ${res.appended.join(", ")}`,
    );
  else console.log("[env] .env already has every key in .env.example.");
  process.exit(0);
}
