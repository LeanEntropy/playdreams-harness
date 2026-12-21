// Lineage stamp for Character Studio registry writes: every event the studio appends to the art
// registry names WHO asked (the harness actor the host resolved: STUDIO_UI_ACTOR for page routes,
// the link's actor for MCP; never a value from the request) and WHICH art direction was live,
// as the art-direction sha256 prefix read at write time (sprite-studio-image-plan.mjs readArtDirection).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "./art-registry.mjs";

const ART_DIRECTION = join(".playdreams", "var", "jen", "art-direction.json");
const str = (v) => (typeof v === "string" && v ? v : null);

/** The art-direction sha256 prefix (8 hex), or null when there is no art direction. */
export function artDirectionFingerprint(repoRoot) {
  try {
    return createHash("sha256")
      .update(readFileSync(join(repoRoot, ART_DIRECTION)))
      .digest("hex")
      .slice(0, 8);
  } catch {
    return null;
  }
}

/** → { actor, artDirectionFingerprint }. A missing or nameless actor throws code NO_ACTOR. */
export function lineageStamp({ repoRoot, actor }) {
  if (!actor || typeof actor !== "object" || !str(actor.type))
    throw Object.assign(new Error("A character registry write needs an actor"), {
      code: "NO_ACTOR",
    });
  // Only the fields art-registry-record-build.mjs pickActor accepts.
  const picked = { type: actor.type, name: str(actor.name), via: str(actor.via) ?? "cli" };
  if (str(actor.sessionId)) picked.sessionId = actor.sessionId;
  if (str(actor.by)) picked.by = actor.by.slice(0, 39);
  return { actor: picked, artDirectionFingerprint: artDirectionFingerprint(repoRoot) };
}

/** An append bound to one actor; the stamp wins over any actor or fingerprint in the event. */
export function stampedAppend(repoRoot, actor) {
  return (event) => appendEvent(repoRoot, { ...event, ...lineageStamp({ repoRoot, actor }) });
}
