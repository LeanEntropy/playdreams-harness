// placeholder-attest.mjs — integrity, authorization and declarations for the placeholder ledger.
//
// ── HONEST SCOPE (read this before trusting anything below) ──────────────────
// This is ACCIDENTAL-FAILURE and CASUAL-MISTAKE detection. It is NOT adversarial attestation, and
// nothing here should ever be described as one. A keyed MAC or signature is impossible in this
// harness: the verifier holds no secret, so every hash in this file is recomputable by anyone who
// can run the harness — a determined local actor can rewrite the whole ledger, re-chain it, and no
// check here will notice. Real approval attestation needs a signature over a verifier-held trust
// root, which does not exist and is not claimed.
//
// What the append chain DOES buy, and why it is worth the code: a hand-edited entry, a dropped or
// reordered stamp, a truncated write, a record pasted in from another project, or a merge that
// resurrected an old ledger all BREAK a link. A broken chain then reads as "no ledger at all"
// (every art digest unknown → fail-closed on production), never as "all clear" — which is the
// failure mode that matters, because the realistic threat here is a mistake, not an attacker.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Canonical serialization + entry hash: the same shape as release-verify-core.mjs (that module is
// owned elsewhere and must not be edited from here, so the two pure helpers are re-implemented).
export function canonicalStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}
export function hashEntry(entry) {
  return `sha256:${createHash("sha256").update(canonicalStringify(entry)).digest("hex")}`;
}
const eq = (a, b) => canonicalStringify(a ?? null) === canonicalStringify(b ?? null);

// The link a newly appended entry must carry: the hash of the whole PREVIOUS stored entry (which
// itself carries its own prevEntryHash), so editing any earlier entry breaks every link after it.
export function chainPrev(ledger) {
  const list = ledger?.entries ?? [];
  return list.length ? hashEntry(list[list.length - 1]) : null;
}

// → { status: "ok" | "legacy-unchained" | "broken", legacyCount, index, reason }.
// A LEADING run of entries with no prevEntryHash is tolerated as pre-chain legacy (they are reported
// and never silently pass production); once chaining has begun every following entry must link.
export function verifyLedgerChain(ledger) {
  const list = ledger?.entries ?? [];
  let legacyCount = 0;
  let started = false;
  // `head` (written by writeLedger) closes the one hole the links alone leave: the LAST entry has no
  // successor to notice an edit to it.
  if (ledger?.head !== undefined && list.length && ledger.head !== hashEntry(list[list.length - 1]))
    return {
      status: "broken",
      legacyCount: 0,
      index: list.length - 1,
      reason: "ledger head does not match the last stored entry — the tail was edited or truncated",
    };
  for (let i = 0; i < list.length; i++) {
    const link = list[i]?.prevEntryHash;
    if (link === undefined) {
      if (started)
        return {
          status: "broken",
          legacyCount,
          index: i,
          reason: `entry ${i} carries no prevEntryHash after the chain had begun — an unchained append or a deleted link`,
        };
      legacyCount++;
      continue;
    }
    started = true;
    const expected = i === 0 ? null : hashEntry(list[i - 1]);
    if (link !== expected)
      return {
        status: "broken",
        legacyCount,
        index: i,
        reason: `entry ${i} prevEntryHash does not match stored entry ${i - 1} — the ledger was edited, reordered or truncated`,
      };
  }
  if (legacyCount)
    return {
      status: "legacy-unchained",
      legacyCount,
      index: null,
      reason: `${legacyCount} ledger entr(y|ies) predate append-chain integrity and cannot be corroborated`,
    };
  return { status: "ok", legacyCount: 0, index: null, reason: null };
}

// ── declarations (chained entries, not free-floating fields) ─────────────────
// A declaration is appended as an ENTRY so the chain covers it. The CLI also mirrors it onto a
// top-level ledger field for human legibility; declarationsOf() honours the ENTRY and reports a
// mirror that is absent from — or disagrees with — the chain instead of trusting it.
const DECLARATION = "declaration";
function pushDeclaration(ledger, body) {
  const entry = { kind: DECLARATION, ...body, prevEntryHash: chainPrev(ledger) };
  ledger.entries.push(entry);
  return entry;
}

export function declareNoExternalArt(ledger, { reason, by, now = () => new Date() } = {}) {
  if (!by) throw new Error("declare-no-external-art needs --by (declarations are attributable)");
  if (String(reason ?? "").trim().length < 12)
    throw new Error(
      "declare-no-external-art needs a substantive --reason: why this build legitimately ships no external art (procedural/text-only/font-free…)",
    );
  return pushDeclaration(ledger, {
    declaration: "no-external-art",
    artDeclaration: {
      noExternalArt: true,
      reason: String(reason).trim(),
      by,
      at: now().toISOString(),
    },
  });
}

export function declareSlots(ledger, { slots, by, now = () => new Date() } = {}) {
  if (!by) throw new Error("declare-slots needs --by (declarations are attributable)");
  const list = [
    ...new Set(
      (slots ?? [])
        .flatMap((s) => String(s).split(","))
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => (s.startsWith("res://") ? s : `res://${s.replace(/^\/+/, "")}`)),
    ),
  ];
  if (!list.length) throw new Error("declare-slots needs at least one --slot <res://path>");
  return pushDeclaration(ledger, {
    declaration: "expected-slots",
    expectedSlots: list,
    by,
    at: now().toISOString(),
  });
}

export function declarationsOf(ledger) {
  let artDeclaration = null;
  let expectedSlots = null;
  for (const e of ledger?.entries ?? []) {
    if (e?.kind !== DECLARATION) continue;
    if (e.declaration === "no-external-art") artDeclaration = e.artDeclaration ?? null;
    else if (e.declaration === "expected-slots") expectedSlots = e.expectedSlots ?? null;
  }
  const issues = [];
  if (ledger?.artDeclaration && !eq(ledger.artDeclaration, artDeclaration))
    issues.push("artDeclaration");
  if (ledger?.expectedSlots && !eq(ledger.expectedSlots, expectedSlots))
    issues.push("expectedSlots");
  return { artDeclaration, expectedSlots, issues };
}

// ── what may be approved, and on what evidence ───────────────────────────────
// Policy for the ledger's `stamp` command, pure so the refusal is testable without a process.
// approved-original is NEVER mintable from a bare --digest: an approval must resolve real
// derivatives through Godot's import sidecars, so it carries the source path, the import fingerprint
// and one entry per export target. Direct-digest stamping stays open for the PROVISIONAL classes
// (greybox / footage-extracted / asset-bank-placeholder), which grant nothing.
// `stampsFor(gameRoot, source)` is injected to keep this module free of the ledger's imports.
export function planStamp(a, { gameRoot, stampsFor } = {}) {
  if (!a.by || !a.provenance) throw new Error("stamp needs --provenance and --by");
  if (a.provenance === "approved-original" && !a.source)
    throw new Error(
      "approved-original requires --source <res://path>: a bare --digest approval is refused — it binds no source, no import fingerprint and no export target",
    );
  if (a.source) {
    const stamps = stampsFor(gameRoot, a.source);
    if (!stamps.length)
      throw new Error(
        `no imported derivatives found for ${a.source} under .godot/imported — re-import first`,
      );
    return stamps.map((s) => ({ ...s, provenance: a.provenance, stampedBy: a.by, note: a.note }));
  }
  if (a.digest)
    return [
      {
        digest: a.digest,
        provenance: a.provenance,
        sourcePath: null,
        stampedBy: a.by,
        note: a.note,
      },
    ];
  throw new Error("stamp needs --source <res-path> or --digest <md5>");
}

// ── authorization for the dangerous migration ────────────────────────────────
// adopt-current-as-approved blesses EVERY art digest in an artifact at once. It stays available for
// migrating an existing project, but only against a separate authorization artifact naming the exact
// artifact hash, an approver and a reason — so the act is deliberate, attributable and reviewable.
// Again: this detects "ran the wrong command on the wrong build", not a forger.
export function readAuthorization(file, { artifactSha256 = null, readFileFn = readFileSync } = {}) {
  const raw = String(readFileFn(file, "utf8"));
  const digest = `sha256:${createHash("sha256").update(raw).digest("hex")}`;
  let j;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    throw new Error(`authorization file ${file} is not valid JSON: ${String(e?.message ?? e)}`);
  }
  for (const k of ["artifactSha256", "approver", "reason"])
    if (typeof j?.[k] !== "string" || !j[k].trim())
      throw new Error(`authorization file ${file} needs a non-empty "${k}"`);
  const declared = j.artifactSha256.replace(/^sha256:/, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(declared))
    throw new Error(
      `authorization artifactSha256 must be 64 hex chars (got "${j.artifactSha256}")`,
    );
  const actual = String(artifactSha256 ?? "")
    .replace(/^sha256:/, "")
    .toLowerCase();
  if (actual && declared !== actual)
    throw new Error(
      `authorization names artifact ${declared} but this artifact hashes to ${actual} — it authorizes a DIFFERENT build`,
    );
  return { approver: j.approver.trim(), reason: j.reason.trim(), artifactSha256: declared, digest };
}
