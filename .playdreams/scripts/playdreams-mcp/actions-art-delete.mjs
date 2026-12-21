// art_delete (plan 2026-11-20 §7, §10, task D2): Jen moves one asset into the trash from her own
// checkout (the MCP `workdir`, required; invoke resolves it to meta.target). The same delete
// request as the Gallery's POST gallery/delete, so both answer the same codes. A refusal is
// RETURNED (not thrown) so the caller sees its code; an in-game asset answers
// IN_BUILD_CONFIRM_REQUIRED with where it is used until confirm_in_build is true.
import { DeleteError } from "../art-delete.mjs";
import { deleteRequest, refusalBody } from "../art-gallery-delete-route.mjs";
import { actorFor } from "./art-actor.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export const ART_DELETE_ACTIONS = [
  {
    name: "art_delete",
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Move one asset (path or pathId, and the sha256 you saw in art_show) and its sidecars into the trash, in your working copy (workdir) only. Authored .tres/.json/scenes are never deleted. An asset in the build answers IN_BUILD_CONFIRM_REQUIRED with its usages: show them to the artist, and only on their go-ahead retry with confirm_in_build true. Restore with `art-studio.mjs trash restore <trashId>`.",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", maxLength: 400, description: "project-relative path" },
        pathId: { type: "string", pattern: "^p-[0-9a-f]{24}$" },
        sha256: { type: "string", pattern: "^[0-9a-f]{64}$", description: "the version you saw" },
        confirm_in_build: { type: "boolean", default: false },
      },
      required: ["sha256"],
      additionalProperties: false,
    },
    validate: (a) => {
      if (!a.path === !a.pathId) throw fail(400, "BAD_ARGS", "pass exactly one of path or pathId");
    },
    handler: (a, deps, meta) => {
      if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
      const home = deps?.studio?.repoRoot ?? deps?.home ?? meta.target.root;
      const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
      const sel = { path: a.path, pathId: a.pathId, sha256: a.sha256 };
      const confirmInBuild = a.confirm_in_build === true;
      try {
        const out = deleteRequest(home, meta.target, { ...sel, confirmInBuild }, { actor });
        return { ok: true, trashId: out.trashId, files: out.files };
      } catch (e) {
        if (e instanceof DeleteError) return refusalBody(e, { root: home });
        throw e;
      }
    },
  },
];
