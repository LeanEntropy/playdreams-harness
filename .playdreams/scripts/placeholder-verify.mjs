// placeholder-verify.mjs — the artifact-bound never-ship gate: pure evaluate(manifest, ledger) →
// verdict, consulted by export-android.mjs --release and EVERY store-deploy.mjs path (upload,
// promotion, validate, bundle — the Tier-2/3 foundation — and non-Play artifacts).
//
// The rules (plan v2 §7.1, corrected by the PCK spike and the 2026-08-03 adversarial review):
//   • an art digest with NO ledger record is `unknown-provenance` and BLOCKS a release track —
//     absent provenance never reads as all-clear;
//   • clearing requires a DIFFERENT digest carrying approved-original (or an attributable ledger
//     stamp); a metadata mutation changes no packed digest and therefore clears nothing;
//   • an approved-original record clears an entry only when it was approved FOR THAT SOURCE
//     (`source-path-mismatch` otherwise) and its import fingerprint still matches;
//   • a new digest whose sourcePath already has an approved-original stamp — or a moved import
//     fingerprint — is a RE-STAMP event (`restamp-needed`), reported distinctly with the exact
//     command, never as a dead end; a BROKEN ledger chain reads as NO ledger, never as all-clear;
//   • an unclassifiable `.godot/imported/` entry is `unknown-packed-type` and BLOCKS (art the gate
//     cannot see is not art it has cleared); ZERO recognized art does not pass production without an
//     explicit ledger declaration, and declared expected slots must resolve to packaged entries;
//   • a binding:"source" manifest (the labelled fallback) can never satisfy a release track on its
//     own — it does not see the artifact;
//   • scope: `production` BLOCKS; internal/closed/open PASS WITH WARNINGS (a gate that blocks
//     playtesting gets disabled).
// Honest limit: a direct console/fastlane upload is an administrative bypass the harness cannot
// prevent, and the ledger chain is accident detection, not attestation (see placeholder-attest.mjs).
// This gate guarantees no HARNESS command exports or ships an unapproved asset.
//
//   node placeholder-verify.mjs <artifact> [--track <t>] [--project <d>] [--base-pack <f>] [--json]
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  classifyEntry,
  readArtifactManifest,
  sourceBoundManifest,
  UNKNOWN_PACKED_TYPE,
} from "./asset-manifest.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import { isNewerPack, newerPackVerdict } from "./lib/newer-pack.mjs";
import { repoRoot } from "./paths.mjs";
import { declarationsOf, verifyLedgerChain } from "./placeholder-attest.mjs";
import {
  emptyLedger,
  latestApprovedForSource,
  lookupDigest,
  lookupSourceMd5,
  readLedger,
} from "./placeholder-ledger.mjs";

// Same class model as store-deploy's verifyTrackClass (kept dependency-light here — store-deploy
// pulls the whole fastlane surface in): unknown/custom names map to `closed`, never to internal.
export function normalizeTrackClass(track) {
  const t = String(track ?? "").toLowerCase();
  if (t === "internal") return "internal";
  if (t === "production" || t === "prod" || t === "release") return "production";
  if (t === "beta" || t === "open") return "open";
  if (t === "alpha" || t === "closed") return "closed";
  return "closed";
}

const RESTAMP_HINT = (src) =>
  `packed bytes changed for ${src} (import params or Godot upgrade) — re-approve with: ` +
  `node .playdreams/scripts/placeholder-ledger.mjs stamp --source "${src}" --provenance approved-original --by <who>`;

// One art entry against the ledger. Returns null when the entry is genuinely approved; otherwise the
// blocking/warning item. An approved-original record only clears an entry when it was approved FOR
// THAT SOURCE (a digest approved in one role must not bless the same bytes reused in another) and
// when the import settings that produced the bytes have not moved under it.
function judgeArtEntry(f, ledger, binding) {
  const rec = binding === "artifact" ? lookupDigest(ledger, f.md5) : lookupSourceMd5(ledger, f.md5);
  const it = { digest: f.md5, path: f.path, sourcePath: rec?.sourcePath ?? f.sourcePath ?? null };
  const bad = (kind, extra) => ({ kind, item: { ...it, ...extra } });
  const restamp = (extra) =>
    bad("restamp", {
      reason: "restamp-needed",
      hint: RESTAMP_HINT(f.sourcePath ?? rec?.sourcePath),
      ...extra,
    });
  if (rec?.provenance === "approved-original") {
    if (rec.sourcePath && f.sourcePath && rec.sourcePath !== f.sourcePath)
      return bad("mismatch", {
        sourcePath: f.sourcePath,
        approvedFor: rec.sourcePath,
        reason: "source-path-mismatch",
      });
    const moved =
      rec.importFingerprint && f.importFingerprint && rec.importFingerprint !== f.importFingerprint;
    return moved
      ? restamp({ priorDigest: rec.digest, detail: "import fingerprint changed since approval" })
      : null;
  }
  if (rec) return bad("provisional", { reason: `provisional:${rec.provenance}` });
  const prior =
    f.sourcePath && binding === "artifact" ? latestApprovedForSource(ledger, f.sourcePath) : null;
  if (prior && prior.digest !== f.md5) return restamp({ priorDigest: prior.digest });
  return bad("unknown", { reason: "unknown-provenance" });
}

// Pure. manifest may be null (nothing derivable — fail-closed on release tracks).
export function evaluatePlaceholders({
  manifest,
  ledger = emptyLedger(),
  trackClass = "production",
}) {
  const policy = trackClass === "production" ? "block" : "warn";
  // biome-ignore format: one line per counter reads worse than the whole tally at a glance
  const zero = { art: 0, approved: 0, unknown: 0, provisional: 0, restamp: 0, mismatch: 0, unknownType: 0 };
  const base = { policy, trackClass, binding: manifest?.binding ?? "none" };
  if (!manifest) {
    const reason =
      policy === "block"
        ? "placeholder gate BLOCKED: no manifest could be derived from the artifact or the source tree — absent provenance never reads as all-clear"
        : `placeholder gate WARNING (${trackClass} passes): no manifest could be derived — provenance is unknown`;
    const items = [{ reason: "manifest-unreadable" }];
    return { ...base, ok: policy !== "block", counts: zero, items, reason };
  }

  const items = [];
  const counts = { ...zero };

  // Ledger integrity FIRST. A broken chain is NOT a clean ledger: it reads as NO ledger (every art
  // digest unknown → fail-closed), never as all-clear. Pre-chain legacy entries stay usable for
  // reporting but raise their own blocking item, so they cannot quietly satisfy production either.
  const chain = verifyLedgerChain(ledger);
  const led = chain.status === "broken" ? emptyLedger() : ledger;
  if (chain.status !== "ok")
    items.push({
      reason: chain.status === "broken" ? "ledger-chain-broken" : "ledger-unchained-legacy",
      detail: chain.reason,
    });
  const { artDeclaration, expectedSlots, issues } = declarationsOf(led);
  for (const field of issues)
    items.push({
      reason: "declaration-unchained",
      detail: `ledger.${field} is not backed by a matching chained declaration entry — ignored`,
    });

  const artFiles = [];
  for (const f of manifest.files) {
    const cls = classifyEntry(f.path);
    if (cls === UNKNOWN_PACKED_TYPE) {
      counts.unknownType++;
      const detail =
        "an imported derivative this harness cannot classify — it may carry art the gate cannot see (new Godot import format, imported scene, renamed payload)";
      items.push({ digest: f.md5, path: f.path, reason: UNKNOWN_PACKED_TYPE, detail });
      continue;
    }
    if (cls !== "art") continue;
    counts.art++;
    artFiles.push(f);
    const judged = judgeArtEntry(f, led, manifest.binding);
    if (!judged) {
      counts.approved++;
      continue;
    }
    counts[judged.kind]++;
    items.push(judged.item);
  }

  // A zero-art artifact is NOT evidence of a clean build — art can live in embedded subresources,
  // shaders, generated atlases, or a payload outside the classifier. It passes production only with
  // an explicit, attributable declaration in the ledger.
  if (manifest.binding === "artifact" && counts.art === 0 && !artDeclaration?.noExternalArt)
    items.push({
      reason: "zero-art-undeclared",
      detail:
        "no recognized art assets in the artifact and no ledger declaration that this build ships none — " +
        'declare it with: node .playdreams/scripts/placeholder-ledger.mjs declare-no-external-art --reason "<why>" --by <who>',
    });

  // Declared slots must actually be IN the package: an approved asset dropped by an export preset
  // (or renamed out of the classifier) is a silent hole this closes.
  const packed = new Set(artFiles.map((f) => f.sourcePath).filter(Boolean));
  const detail = "declared as an expected art slot but no packaged art entry resolves to it";
  for (const slot of expectedSlots ?? [])
    if (!packed.has(slot))
      items.push({ reason: "expected-slot-missing", sourcePath: slot, detail });

  const breakdown =
    `${counts.unknown} unknown, ${counts.provisional} provisional, ${counts.restamp} need re-stamp, ` +
    `${counts.mismatch} approved for a different source, ${counts.unknownType} unknown packed type`;
  // Gate-level (non-per-asset) blockers named in the reason, so the message says WHY and not just
  // how many: a broken chain or an undeclared zero-art artifact is invisible in the counts.
  const gateFlags = [...new Set(items.filter((i) => !i.digest).map((i) => i.reason))];
  const flagText = gateFlags.length ? `; ${gateFlags.join(", ")}` : "";
  const declText =
    counts.art === 0 && artDeclaration?.noExternalArt
      ? ` — no-external-art declared by ${artDeclaration.by}: ${artDeclaration.reason}`
      : "";
  const passText = `placeholder gate passed: ${counts.art} art asset(s), all approved-original (artifact-bound)${declText}`;

  let ok;
  let reason;
  if (policy === "warn") {
    ok = true;
    reason =
      items.length === 0 && manifest.binding === "artifact"
        ? passText
        : `placeholder gate WARNING (${trackClass} passes): binding=${manifest.binding}; ${breakdown}${flagText}`;
  } else if (manifest.binding !== "artifact") {
    ok = false;
    reason =
      `placeholder gate BLOCKED: manifest is source-bound ("${manifest.source}") — it proves only that ` +
      `approved sources were offered to the export, not that these bytes are in this artifact; a release ` +
      `track requires artifact binding (${breakdown})`;
  } else if (items.length > 0) {
    ok = false;
    reason = `placeholder gate BLOCKED (production): ${items.length} unresolved item(s) over ${counts.art} art asset(s) — ${breakdown}${flagText}`;
  } else {
    ok = true;
    reason = passText;
  }
  return {
    ...base,
    ok,
    counts,
    items,
    reason,
    chain: chain.status,
    ...(manifest.base ? { base: manifest.base, patch: manifest.patch } : {}),
  };
}

// Artifact manifest, else the labelled source binding. Never throws. recordRef: its release record.
export function placeholderVerdict({
  artifactPath = null,
  projectRoot = null,
  trackClass = "production",
  readFileFn = readFileSync,
  manifest = null,
  ledger = null,
  basePack = null,
  recordRef = { root: projectRoot, file: artifactPath },
} = {}) {
  let m = manifest;
  let manifestError = null;
  if (!m && artifactPath) {
    try {
      m = readArtifactManifest(artifactPath, { readFileFn, basePack });
    } catch (e) {
      if (isNewerPack(e)) return newerPackVerdict(e, trackClass, recordRef);
      manifestError = String(e?.message ?? e);
    }
  }
  if (!m && projectRoot) {
    try {
      m = sourceBoundManifest(resolveGameRoot(projectRoot));
    } catch {
      /* stays null — evaluate blocks on release tracks */
    }
  }
  let led = ledger;
  let ledgerError = null;
  if (!led && projectRoot != null) {
    try {
      led = readLedger(projectRoot);
    } catch (e) {
      ledgerError = String(e?.message ?? e); // malformed ledger reads as EMPTY → all unknown (fail-closed)
    }
  }
  const v = evaluatePlaceholders({ manifest: m, ledger: led ?? emptyLedger(), trackClass });
  if (manifestError) {
    v.manifestError = manifestError;
    v.reason += ` [artifact table unreadable: ${manifestError}]`;
  }
  if (ledgerError) {
    v.ledgerError = ledgerError;
    v.reason += ` [ledger unreadable: ${ledgerError}]`;
  }
  return v;
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  let artifact = null;
  let track = "production";
  let project = null;
  let basePack = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--track") track = argv[++i];
    else if (argv[i] === "--project") project = path.resolve(argv[++i]);
    else if (argv[i] === "--base-pack") basePack = path.resolve(argv[++i]);
    else if (!argv[i].startsWith("--")) artifact = path.resolve(argv[i]);
  }
  if (!artifact) {
    console.error(
      "usage: node placeholder-verify.mjs <artifact> [--track <t>] [--project <d>] [--base-pack <f>] [--json]",
    );
    process.exit(2);
  }
  const v = placeholderVerdict({
    artifactPath: artifact,
    projectRoot: project ?? repoRoot(import.meta.url),
    trackClass: normalizeTrackClass(track),
    basePack,
  });
  if (argv.includes("--json")) console.log(JSON.stringify(v, null, 2));
  else {
    console.log(`[placeholder-verify] ${v.reason}`);
    for (const it of v.items.slice(0, 25))
      console.log(
        `  ${v.ok ? "[ ]" : "[X]"} ${it.digest ?? "-"}  ${it.reason}  ${it.path ?? ""}${it.sourcePath ? `  <- ${it.sourcePath}` : ""}`,
      );
    if (v.items.length > 25) console.log(`  ... and ${v.items.length - 25} more`);
  }
  process.exit(v.notChecked && !v.allowedByUser ? 2 : v.ok ? 0 : 1);
}
