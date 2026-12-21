// The Settings page's Owner controls (owner-settings.mjs): the fix budget, the template-scan skip and
// clearing a review rejection.
//   GET  /api/settings/owner  (token)     -> describeOwnerSettings
//   POST /api/settings/owner  (page key)  { action, n?, feature? } -> the view after it
// Same bar as the other Settings writes (video-settings-routes.mjs, which mounts this): a read needs
// the link token, a write the running host's page key, which only the artist's browser holds. No
// tool can send it: these are the owner's decisions, applied at once with no approval card.
import { applyOwnerAction, describeOwnerSettings } from "../owner-settings.mjs";
import { checkRequest, secretsMatch } from "../sprite-studio-auth.mjs";
import { PAGE_KEY_HEADER } from "./approvals.mjs";
import { readJson } from "./live-json.mjs";
import { sendJson } from "./live-stream.mjs";

export const OWNER_SETTINGS_ROUTE = "/api/settings/owner";

/** createOwnerSettingsRoutes({ ctx, repoRoot }) -> { handle(req, res) -> handled? } */
export function createOwnerSettingsRoutes({ ctx, repoRoot }) {
  return {
    async handle(req, res) {
      if ((req.url ?? "").split("?")[0] !== OWNER_SETTINGS_ROUTE) return false;
      const m = req.method;
      if (m !== "GET" && m !== "POST") {
        sendJson(res, 405, { ok: false, code: "BAD_METHOD", error: "GET or POST" });
        return true;
      }
      const a = checkRequest(req, { port: ctx.port, token: ctx.token });
      if (!a.ok) {
        sendJson(res, a.status, { ok: false, code: a.code, error: a.error });
        return true;
      }
      if (m === "POST" && !secretsMatch(req.headers[PAGE_KEY_HEADER], ctx.pageKey)) {
        sendJson(res, 403, {
          ok: false,
          code: "BAD_PAGE_KEY",
          error: "this route needs the page key",
        });
        return true;
      }
      try {
        if (m === "GET") sendJson(res, 200, { ok: true, ...describeOwnerSettings(repoRoot) });
        else {
          const b = await readJson(req, 16 * 1024);
          sendJson(res, 200, { ok: true, ...applyOwnerAction(repoRoot, b ?? {}) });
        }
      } catch (e) {
        sendJson(res, e?.status ?? 500, {
          ok: false,
          code: e?.code ?? "ERROR",
          error: e?.status ? e.message : "failed",
        });
      }
      return true;
    },
  };
}
