// placeholder-ledger.mjs — the provenance ledger the never-ship gate consults: PACKED digest →
// { provenance, sourcePath, stampedBy, ... }. Jen single-writes it (.playdreams/var/jen/). Keyed on
// the packed derivative's digest, NOT the source hash — Godot packs .godot/imported/*.ctex, never the
// source PNG (spike-verified), so a source-hash key would match nothing. One source has ONE digest
// PER EXPORT TARGET (ctex / s3tc.ctex / etc2 / astc...), so stamping is per-target: `stamp --source`
// records every derivative currently in .godot/imported for that source. An import-param change or a
// Godot upgrade changes the packed bytes — that is a RE-STAMP event (placeholder-verify reports it as
// `restamp-needed`, distinct from unknown provenance), not a violation.
//
//   node placeholder-ledger.mjs stamp --source <res://path> --provenance <p> --by <who>
//        [--project <dir>] [--note <s>]           # stamps every current derivative of that source
//   node placeholder-ledger.mjs stamp --digest <md5> --provenance <p> --by <who>   # NOT approvable
//   node placeholder-ledger.mjs declare-no-external-art --reason <s> --by <who>
//   node placeholder-ledger.mjs declare-slots --slot <res://path> [--slot ...] --by <who>
//   node placeholder-ledger.mjs adopt-current-as-approved --artifact <f> --authorization <f> --by <w>
//        # one-shot legacy migration: stamp every ART digest in the artifact as approved-original
//   node placeholder-ledger.mjs list [--project <dir>] [--json]
import "./lib/script-run.mjs";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { importFingerprintOf, isArtEntry, readArtifactManifest } from "./asset-manifest.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { JEN_DIR, repoRoot } from "./paths.mjs";
import {
  chainPrev,
  declareNoExternalArt,
  declareSlots,
  planStamp,
  readAuthorization,
} from "./placeholder-attest.mjs";

export const PROVENANCE = [
  "greybox",
  "footage-extracted",
  "asset-bank-placeholder",
  "approved-original",
];
export const PLACEHOLDER_LEDGER = `${JEN_DIR}/placeholder-ledger.json`;
export const ledgerPathFor = (root) => path.join(root, PLACEHOLDER_LEDGER);

export function emptyLedger() {
  return { version: 1, entries: [] };
}

// Strict read: missing → empty (a fresh project); malformed/wrong-shape → THROW. The verifier treats
// a throw as "no ledger" (everything unknown → fail-closed), never as all-clear.
export function readLedger(root) {
  const p = ledgerPathFor(root);
  if (!existsSync(p)) return emptyLedger();
  const parsed = JSON.parse(readFileSync(p, "utf8"));
  if (!parsed || !Array.isArray(parsed.entries))
    throw new Error(`[placeholder-ledger] ${p} is malformed (no entries array)`);
  return parsed;
}

// Atomic write (unique temp + rename), matching the release-verify writer's shape.
export function writeLedger(root, ledger) {
  ledger.head = chainPrev(ledger); // seals the tail: an edit to the LAST entry has no successor link
  const target = ledgerPathFor(root);
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`);
  renameSync(tmp, target);
  return target;
}

// ── pure lookups (append-only: the LAST matching entry wins) ─────────────────
export function lookupDigest(ledger, digest) {
  const list = ledger?.entries ?? [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i]?.digest === digest) return list[i];
  return null;
}
export function lookupSourceMd5(ledger, sourceMd5) {
  const list = ledger?.entries ?? [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i]?.sourceMd5 === sourceMd5) return list[i];
  return null;
}
export function latestApprovedForSource(ledger, sourcePath) {
  const list = ledger?.entries ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (e?.sourcePath === sourcePath && e.provenance === "approved-original") return e;
  }
  return null;
}

// Pure: validate + append one stamp. Returns the appended entry.
export function addStamp(ledger, stamp, { now = () => new Date() } = {}) {
  const { digest, provenance, stampedBy } = stamp || {};
  if (!/^[0-9a-f]{32}$/.test(String(digest || "")))
    throw new Error(`addStamp: digest must be 32 lowercase hex chars (got "${digest}")`);
  if (!PROVENANCE.includes(provenance))
    throw new Error(`addStamp: provenance must be one of ${PROVENANCE.join("|")}`);
  if (!stampedBy) throw new Error("addStamp: stampedBy is required (stamps are attributable)");
  const entry = {
    digest,
    provenance,
    sourcePath: stamp.sourcePath ?? null,
    sourceMd5: stamp.sourceMd5 ?? null,
    packedPath: stamp.packedPath ?? null,
    target: stamp.target ?? null,
    // The import fingerprint binds the approval to the importer settings that produced these bytes:
    // a target/option/engine change alters it and the verifier reports a re-stamp, not an approval.
    ...(stamp.importFingerprint ? { importFingerprint: stamp.importFingerprint } : {}),
    stampedBy,
    stampedAt: now().toISOString(),
    ...(stamp.note ? { note: stamp.note } : {}),
    ...(stamp.authorizationDigest ? { authorizationDigest: stamp.authorizationDigest } : {}),
    prevEntryHash: chainPrev(ledger),
  };
  ledger.entries.push(entry);
  return entry;
}

// ── stamping from Godot's own import sidecars ────────────────────────────────
// .godot/imported/<basename>-<md5(res-path)>.<target> is the packed derivative; its bytes ARE what
// the PCK table digests (spike: dest_md5 == packed md5, deterministic across re-imports). The .md5
// sidecar carries the engine-computed source_md5, kept for human legibility.
export function stampsForSource(gameRoot, sourcePath, { readFileFn = readFileSync } = {}) {
  const norm = sourcePath.startsWith("res://")
    ? sourcePath
    : `res://${sourcePath.replaceAll("\\", "/")}`;
  const pathHash = createHash("md5").update(norm).digest("hex");
  const base = norm.split("/").pop();
  const dir = path.join(gameRoot, ".godot", "imported");
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.startsWith(`${base}-${pathHash}`));
  } catch {
    return [];
  }
  const md5Sidecar = names.find((n) => n.endsWith(".md5"));
  let sourceMd5 = null;
  if (md5Sidecar) {
    try {
      sourceMd5 =
        /source_md5\s*=\s*"([0-9a-f]{32})"/.exec(
          readFileFn(path.join(dir, md5Sidecar), "utf8"),
        )?.[1] ?? null;
    } catch {
      /* sidecar unreadable — sourceMd5 stays null */
    }
  }
  // The on-disk .import sidecar sits next to the SOURCE; the same file is packed into the artifact,
  // so both sides fingerprint identically while the importer settings are unchanged.
  let importFingerprint = null;
  try {
    importFingerprint = importFingerprintOf(
      readFileFn(path.join(gameRoot, `${norm.replace(/^res:\/\//, "")}.import`), "utf8"),
    );
  } catch {
    /* no sidecar (a directly-packed source) — the entry simply carries no fingerprint */
  }
  const prefix = `${base}-${pathHash}.`;
  return names
    .filter((n) => !n.endsWith(".md5") && !n.endsWith(".import"))
    .map((n) => ({
      digest: createHash("md5")
        .update(readFileFn(path.join(dir, n)))
        .digest("hex"),
      target: n.startsWith(prefix) ? n.slice(prefix.length) : n,
      packedPath: `.godot/imported/${n}`,
      sourcePath: norm,
      sourceMd5,
      ...(importFingerprint ? { importFingerprint } : {}),
    }));
}

// Pure: the one-shot legacy migration — every ART digest in the manifest becomes approved-original.
// Deliberately loud: every entry it writes carries note:"adopt-current-as-approved" plus the digest
// of the authorization artifact that permitted it, so a bulk adoption is never mistaken for a
// per-asset review (the CLI refuses to run this without one).
export function adoptFromManifest(
  ledger,
  manifest,
  { by, now = () => new Date(), note, authorizationDigest = null } = {},
) {
  const added = [];
  for (const f of manifest.files) {
    if (!isArtEntry(f.path)) continue;
    added.push(
      addStamp(
        ledger,
        {
          digest: f.md5,
          provenance: "approved-original",
          sourcePath: f.sourcePath ?? null,
          packedPath: f.path,
          importFingerprint: f.importFingerprint ?? null,
          stampedBy: by,
          note: note ?? "adopt-current-as-approved",
          authorizationDigest,
        },
        { now },
      ),
    );
  }
  return added;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function cliArgs(argv) {
  const a = { cmd: null, project: null, slots: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v === "--project") a.project = path.resolve(argv[++i]);
    else if (v === "--source") a.source = argv[++i];
    else if (v === "--digest") a.digest = argv[++i];
    else if (v === "--provenance") a.provenance = argv[++i];
    else if (v === "--by") a.by = argv[++i];
    else if (v === "--note") a.note = argv[++i];
    else if (v === "--reason") a.reason = argv[++i];
    else if (v === "--slot") a.slots.push(argv[++i]);
    else if (v === "--artifact") a.artifact = path.resolve(argv[++i]);
    else if (v === "--authorization") a.authorization = path.resolve(argv[++i]);
    else if (v === "--json") a.json = true;
    else if (!v.startsWith("--") && !a.cmd) a.cmd = v;
  }
  return a;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const a = cliArgs(process.argv.slice(2));
  const root = a.project ?? repoRoot(import.meta.url);
  try {
    if (a.cmd === "stamp") {
      const ledger = readLedger(root);
      const added = planStamp(a, {
        gameRoot: resolveGameRoot(root),
        stampsFor: stampsForSource,
      }).map((s) => addStamp(ledger, s));
      writeLedger(root, ledger);
      for (const e of added)
        console.log(
          `[V] stamped ${e.digest} ${e.provenance} (${e.target ?? e.sourcePath ?? "direct"})`,
        );
    } else if (a.cmd === "declare-no-external-art") {
      const ledger = readLedger(root);
      const e = declareNoExternalArt(ledger, { reason: a.reason, by: a.by });
      ledger.artDeclaration = e.artDeclaration; // legible mirror; the chained ENTRY is authoritative
      writeLedger(root, ledger);
      console.log(`[V] declared no-external-art by ${a.by}: ${e.artDeclaration.reason}`);
    } else if (a.cmd === "declare-slots") {
      const ledger = readLedger(root);
      const e = declareSlots(ledger, { slots: a.slots, by: a.by });
      ledger.expectedSlots = e.expectedSlots; // legible mirror; the chained ENTRY is authoritative
      writeLedger(root, ledger);
      console.log(`[V] declared ${e.expectedSlots.length} expected art slot(s) by ${a.by}`);
    } else if (a.cmd === "adopt-current-as-approved") {
      if (!a.by || !a.artifact || !a.authorization)
        throw new Error(
          "adopt-current-as-approved needs --artifact, --by and --authorization <file> " +
            '(JSON: { "artifactSha256", "approver", "reason" })',
        );
      const artifactSha256 = createHash("sha256").update(readFileSync(a.artifact)).digest("hex");
      const auth = readAuthorization(a.authorization, { artifactSha256 });
      console.error(
        `[!!] DANGEROUS MIGRATION: adopt-current-as-approved blesses EVERY art digest in ${a.artifact}\n` +
          `[!!] as approved-original in one act — no asset is individually reviewed. Authorized by\n` +
          `[!!] ${auth.approver}: "${auth.reason}" (${auth.digest}). Every entry is marked as adopted.`,
      );
      const ledger = readLedger(root);
      const manifest = readArtifactManifest(a.artifact);
      const added = adoptFromManifest(ledger, manifest, {
        by: a.by,
        authorizationDigest: auth.digest,
      });
      writeLedger(root, ledger);
      console.log(
        `[V] adopted ${added.length} art digest(s) from ${a.artifact} as approved-original (by ${a.by})`,
      );
    } else if (a.cmd === "list") {
      const ledger = readLedger(root);
      if (a.json) console.log(JSON.stringify(ledger, null, 2));
      else {
        console.log(`${ledger.entries.length} entr(ies) in ${ledgerPathFor(root)}`);
        for (const e of ledger.entries)
          console.log(
            e.kind === "declaration"
              ? `  ${"-".repeat(32)}  declaration: ${e.declaration}  (${e.by ?? e.artDeclaration?.by}, ${e.at ?? e.artDeclaration?.at})`
              : `  ${e.digest}  ${String(e.provenance).padEnd(22)}  ${e.sourcePath ?? e.packedPath ?? "?"}  (${e.stampedBy}, ${e.stampedAt})`,
          );
      }
    } else {
      console.error(
        "usage: placeholder-ledger.mjs stamp|declare-no-external-art|declare-slots|adopt-current-as-approved|list [options]",
      );
      process.exit(2);
    }
  } catch (e) {
    console.error(`[placeholder-ledger] ${String(e?.message ?? e)}`);
    process.exit(1);
  }
}
