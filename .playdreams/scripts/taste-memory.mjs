// Jen's taste memory: the images a HUMAN approved, keyed by asset so the next generation
// of that same asset can be biased toward the look that already passed.
//
// The loop is closed at both ends, in code, and neither end is a prompt asking an agent to
// remember: `recordApproval` runs off the Companion reply endpoint (the one place a human
// approval becomes data), and `generate()` reads `lastApproved(key, 1)` for the SAME asset
// key. An entry needs a KEY to be worth anything, so an approval whose image has no
// generation record is not stored at all — a keyless row is a write nothing can retrieve.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { isApproveVerdict } from "./companion-lifecycle.mjs";
import { readCosts } from "./cost-ledger.mjs";
import { ART_DIRECTION, TASTE_APPROVED } from "./paths.mjs";

export const TASTE_PATH = TASTE_APPROVED;

// THE RELEVANCE BOUNDARY. An asset key is not enough on its own: "the look a human approved for
// `hero`" stops being the right bias the moment the ART DIRECTION changes under it, and replaying
// the old prompt then drags a re-generation back to a palette and style that were deliberately
// abandoned. So an approval records the art direction it was made under, and the read end applies
// the clause only when the current one still matches. One decidable equality, no semantics.
//
// The fingerprint is taken over the PARSED, key-sorted value, not the file bytes, because the two
// ends see it differently: the approval path reads the file, the generator is handed the object.
const canon = (v) => {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canon(v[k])]),
    );
  return v;
};

/** "" for absent/empty art direction — which is a value too: it matches other absences. */
export function fingerprintArtDirection(value) {
  if (value == null) return "";
  if (typeof value === "object" && !Object.keys(value).length) return "";
  return createHash("sha256")
    .update(JSON.stringify(canon(value)))
    .digest("hex")
    .slice(0, 16);
}

/**
 * The fingerprint of the first of `paths` that parses — art-direction.json for a Godot/Unity
 * project, a web prototype's style-card.json when one is passed. "" when there is none.
 */
export function readArtDirectionFingerprint(paths = [ART_DIRECTION]) {
  for (const p of paths) {
    try {
      return fingerprintArtDirection(JSON.parse(readFileSync(p, "utf8")));
    } catch {
      /* absent or unreadable — try the next, then report "none" */
    }
  }
  return "";
}

export function appendApproved(e, path = TASTE_PATH, now = () => new Date().toISOString()) {
  const entry = {
    ts: now(),
    key: e.key,
    payloadRef: e.payloadRef ?? "",
    prompt: e.prompt ?? "",
    notes: e.notes ?? "",
    artDirection: e.artDirection ?? "",
  };
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify(entry) + "\n");
  return entry;
}

export function readApproved(key, path = TASTE_PATH) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((r) => r.key === key);
}

export function lastApproved(key, n, path = TASTE_PATH) {
  return readApproved(key, path).slice(-n);
}

// A path is compared by its normalized form so a ledger `payloadRef` and a reply `ref`
// written with different separators/prefixes still name the same image. Case is folded ONLY on the
// case-insensitive filesystems: on Linux `Art/Hero.png` and `art/hero.png` are two different
// files, and folding them would join an approval to an image nobody approved.
export const normRef = (p, platform = process.platform) => {
  const s = String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.?\//, "");
  return platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
};

// The APPROVAL EVENT -> taste memory. Called from the Companion reply endpoint with the
// stored reply. Returns the entry written, or null when there is nothing to learn:
// the verdict is not an approval, the reply names no image, or no generation ever
// recorded that image (so we know neither which asset it is nor what prompt made it).
// The cost ledger is the join: it is the one place `assetKey` + `prompt` + the written
// path meet, and it is written by the generator itself.
export function recordApproval(
  reply,
  { costs, path = TASTE_PATH, now, platform, artDirection } = {},
) {
  if (!isApproveVerdict(reply?.verdict)) return null;
  const ref = normRef(reply?.ref, platform);
  if (!ref) return null;
  const rows = costs ?? readCosts();
  let row = null;
  for (const r of rows)
    if (r.outcome === "pass" && normRef(r.payloadRef, platform) === ref) row = r; // last wins
  const key = row?.assetKey;
  if (!key) return null;
  return appendApproved(
    {
      key,
      payloadRef: reply.ref,
      prompt: row.prompt ?? "",
      notes: reply.comment ?? "",
      // Stamped at APPROVAL time — the direction the human was actually looking at.
      artDirection: artDirection ?? readArtDirectionFingerprint(),
    },
    path,
    ...(now ? [now] : []),
  );
}
