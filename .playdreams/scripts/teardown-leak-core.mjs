// teardown-leak-core — the pure matching half of teardown-leak-guard.mjs: index the teardown
// manifests, match repo files against them, adjudicate reviewed false positives. No I/O.
//
// Findings and what they do:
//   hash-match     BLOCK   same bytes as an extracted file (sha256 of the work-tree bytes, or the
//                          git blob id of a tracked/staged file) — a copy. Never adjudicable.
//   root-ref       BLOCK   a text file inside the shipping game dir names a teardown root path.
//   teardown-path  BLOCK   a file inside a teardown directory is tracked by git (set by the scanner).
//   stem-match     WARN    a media/data file named like an extracted asset — often a re-encoded
//                          copy, sometimes a coincidence. Advisory only; a reviewed one can be
//                          silenced in leak-guard.config.json `allow` with a reason.
// Perceptual (near-duplicate image) matching is not implemented; a re-encoded copy is caught by
// name only, which is why stem matches are surfaced on every run instead of being dropped.
import { createHash } from "node:crypto";
import { basename, extname } from "node:path";

export const MEDIA_EXT = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tga",
  ".ktx",
  ".astc",
  ".ogg",
  ".wav",
  ".mp3",
  ".m4a",
  ".json",
  ".bytes",
  ".txt",
  ".atlas",
  ".skel",
  ".csv",
  ".tres",
  ".res",
]);
export const TEXT_EXT = new Set([
  ".gd",
  ".cs",
  ".js",
  ".mjs",
  ".ts",
  ".json",
  ".cfg",
  ".tres",
  ".tscn",
  ".txt",
  ".csv",
  ".godot",
]);
export const DEFAULT_COMMON_STEMS = [
  "icon",
  "config",
  "manifest",
  "background",
  "button",
  "readme",
  "index",
  "data",
  "info",
  "strings",
  "settings",
  "default",
  "main",
  "shadow",
  "logo",
  "font",
  "back",
  "close",
  "arrow",
];
export const DEFAULT_MIN_STEM = 6;
// Tiny files (empty .gitkeep, "{}", a newline) collide by content with anything; never evidence.
export const MIN_HASH_BYTES = 64;
export const BLOCKING_KINDS = new Set(["hash-match", "root-ref", "teardown-path"]);

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
/** The id git gives these bytes as a blob — what `git ls-files -s` prints for a tracked file. */
export const gitBlobOid = (buf) =>
  createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

export const stemOf = (p) => basename(p, extname(p)).toLowerCase();
// A repo copy is often suffixed ("_1", "_v2", "_copy"); the manifest side is matched exactly.
export const repoStems = (p) => {
  const s = stemOf(p);
  const bare = s.replace(/(_(\d+|v\d+|copy|orig|raw))+$/, "");
  return bare === s ? [s] : [s, bare];
};

/** Stem tuning: `commonStems` extends the default list; `minStemLength` overrides the default. */
export function indexManifests(
  manifests,
  { commonStems = [], minStemLength = DEFAULT_MIN_STEM } = {},
) {
  const hashes = new Map();
  const oids = new Map();
  const stems = new Map();
  const common = new Set(
    [...DEFAULT_COMMON_STEMS, ...commonStems].map((s) => String(s).toLowerCase()),
  );
  const roots = [];
  for (const m of manifests) {
    if (m.root) roots.push(m.root);
    for (const f of m.files ?? []) {
      const src = `${m.identity ?? m.slug ?? "teardown"}:${f.path}`;
      if ((f.bytes ?? MIN_HASH_BYTES) >= MIN_HASH_BYTES) {
        if (f.sha256) hashes.set(f.sha256, src);
        if (f.oid) oids.set(f.oid, src);
      }
      const stem = stemOf(f.path);
      if (
        MEDIA_EXT.has(extname(f.path).toLowerCase()) &&
        stem.length >= minStemLength &&
        !common.has(stem)
      )
        stems.set(stem, src);
    }
  }
  return { hashes, oids, stems, roots, files: hashes.size + oids.size };
}

// files: [{ path, sha256?, oid?, text? }] (repo-relative, forward slashes)
export function findLeaks(files, index, { shipDir = null } = {}) {
  const inShip = (p) =>
    shipDir && (shipDir === "." || p === shipDir || p.startsWith(`${shipDir}/`));
  const findings = [];
  for (const f of files) {
    const src = (f.sha256 && index.hashes.get(f.sha256)) || (f.oid && index.oids.get(f.oid));
    if (src) {
      findings.push({ kind: "hash-match", severity: "high", path: f.path, source: src });
      continue;
    }
    const stem = repoStems(f.path).find((s) => index.stems.has(s));
    if (stem && MEDIA_EXT.has(extname(f.path).toLowerCase()))
      findings.push({
        kind: "stem-match",
        severity: "warn",
        path: f.path,
        source: index.stems.get(stem),
      });
    if (inShip(f.path) && f.text) {
      const hay = f.text.replace(/\\\\/g, "\\").toLowerCase();
      for (const root of index.roots) {
        const needles = [root, root.replace(/\\/g, "/")].map((r) => r.toLowerCase());
        if (needles.some((n) => hay.includes(n))) {
          findings.push({ kind: "root-ref", severity: "high", path: f.path, source: root });
          break;
        }
      }
    }
  }
  return findings;
}

/**
 * Split findings into blocking `open`, advisory `warnings`, adjudicated `accepted`, and `rotten`
 * allow entries that match nothing. An allow entry needs a reason and never excuses a blocking kind.
 */
export function adjudicate(findings, allow = []) {
  const used = new Set();
  const open = [];
  const warnings = [];
  const accepted = [];
  for (const f of findings) {
    if (BLOCKING_KINDS.has(f.kind)) {
      open.push(f);
      continue;
    }
    const i = allow.findIndex(
      (a) => a?.path === f.path && typeof a.reason === "string" && a.reason.trim(),
    );
    if (i >= 0) {
      used.add(i);
      accepted.push({ ...f, reason: allow[i].reason });
    } else warnings.push(f);
  }
  const rotten = allow.filter((_, i) => !used.has(i)).map((a) => a?.path);
  return { open, warnings, accepted, rotten };
}
