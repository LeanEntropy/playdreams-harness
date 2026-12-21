// POST /api/art-studio/gallery/import (plan 2026-11-18 §12): the version viewer's "Import to
// <target>". Body { pathId, sha256, rev, dest?, confirmOverwrite? }; the target is ONLY the tab's
// X-PD-Edit-Target header (requestTarget, required: a missing one answers 409
// EDIT_TARGET_REQUIRED), never the version on screen. Behind the gallery's checkRequest (token,
// exact Host, Origin, JSON). A write route: never on the project-assets bridge's read allow-list.
//   200 { ok, copied, unchanged, artId, target }
//   409 { ok: false, code: "OVERWRITE_NEEDS_CONFIRM", files }  → the page's in-page confirm panel
//   409 { ok: false, code: "CHANGED", changed: true, rev? }     → re-inspect, nothing copied
import { importVersion } from "./art-import-version.mjs";
import { SHA_RE, VersionError } from "./art-version-source.mjs";
import { requestTarget } from "./art-write-root.mjs";
import { STUDIO_UI_ACTOR } from "./playdreams-mcp/art-actor.mjs";
import { readJsonBody, sendJson } from "./sprite-studio-api-http.mjs";

const PATH_ID_RE = /^p-[0-9a-f]{24}$/;
const KEYS = new Set(["pathId", "sha256", "rev", "dest", "confirmOverwrite"]);

function badBody(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "a JSON object body";
  const extra = Object.keys(b).find((k) => !KEYS.has(k));
  if (extra) return `unknown field ${extra.slice(0, 40)}`;
  if (!PATH_ID_RE.test(String(b.pathId))) return "pathId";
  if (!SHA_RE.test(String(b.sha256)) || !SHA_RE.test(String(b.rev))) return "sha256 and rev";
  if (b.dest !== undefined && (typeof b.dest !== "string" || b.dest.length > 400)) return "dest";
  if (b.confirmOverwrite !== undefined && typeof b.confirmOverwrite !== "boolean")
    return "confirmOverwrite";
  return "";
}

export async function routeImport(req, res, cfg, home) {
  const target = requestTarget(req, cfg, { required: true });
  const body = await readJsonBody(req);
  const bad = badBody(body);
  if (bad) return sendJson(res, 400, { ok: false, code: "BAD_REQUEST", error: `expected ${bad}` });
  const { pathId, sha256, rev, dest, confirmOverwrite } = body;
  try {
    const out = importVersion(
      home,
      target,
      { pathId, sha256, rev, dest, confirmOverwrite: confirmOverwrite === true },
      { actor: { ...STUDIO_UI_ACTOR } },
    );
    return sendJson(res, 200, { ok: true, ...out });
  } catch (e) {
    if (!(e instanceof VersionError)) throw e;
    const extra = {
      ...(e.files ? { files: e.files } : {}),
      ...(e.changed ? { changed: true } : {}),
      ...(e.rev ? { rev: e.rev } : {}),
    };
    return sendJson(res, e.status, { ok: false, code: e.code, error: e.message, ...extra });
  }
}
