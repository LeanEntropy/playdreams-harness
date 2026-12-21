// The Settings page's video section: which host serves Wan 2.2 when both provider keys are present.
//   GET  /api/settings/video  (token)     -> { model, setting, resolved, providers[] }
//   POST /api/settings/video  (page key)  { wanProvider: "runcomfy" | "dashscope" | null }
//   GET  /api/settings/folders  (token)   -> Ignored folders (art-ignored-folders.mjs describe)
//   POST /api/settings/folders  (page key)  { add?: [folder], remove?: [folder], reset?: true }
//   GET  /api/settings/screenshots  (token)     -> screenshot retention (lib/screenshot-retention.mjs)
//   POST /api/settings/screenshots  (page key)  { retention: n | "off" | null }  (null = the default)
// Same bar as the budget routes (budget-routes.mjs): reads need the link token (any generation), a
// write needs the running host's page key plus the page gate. Not a spend limit, so no budget lock; the
// providers carry key PRESENCE only (secretsPresent), never a value.
import { describeIgnoredFolders, setIgnoredFolders } from "../art-ignored-folders.mjs";
import {
  describeScreenshotRetention,
  setScreenshotRetention,
} from "../lib/screenshot-retention.mjs";
import { checkRequest, secretsMatch } from "../sprite-studio-auth.mjs";
import { describeVideoSettings, writeWanProviderSetting } from "../video-settings.mjs";
import { PAGE_KEY_HEADER } from "./approvals.mjs";
import { readJson } from "./live-json.mjs";
import { sendJson } from "./live-stream.mjs";
import { createOwnerSettingsRoutes } from "./owner-settings-routes.mjs";

export const VIDEO_SETTINGS_ROUTE = "/api/settings/video";
export const FOLDERS_SETTINGS_ROUTE = "/api/settings/folders";
export const SCREENSHOTS_SETTINGS_ROUTE = "/api/settings/screenshots";

/**
 * createVideoSettingsRoutes({ ctx, repoRoot, cfg }) -> { handle(req, res) -> handled? }. `cfg` is
 * the studio config or a getter for it (the Keys page rebuilds it after a save).
 */
export function createVideoSettingsRoutes({ ctx, repoRoot, cfg }) {
  const cfgNow = () => (typeof cfg === "function" ? cfg() : cfg);
  const views = {
    [VIDEO_SETTINGS_ROUTE]: () => describeVideoSettings(repoRoot, cfgNow()?.secretsPresent ?? {}),
    [FOLDERS_SETTINGS_ROUTE]: () => describeIgnoredFolders(repoRoot),
    [SCREENSHOTS_SETTINGS_ROUTE]: () => describeScreenshotRetention(repoRoot),
  };
  const gate = (req, keyed) => {
    const a = checkRequest(req, { port: ctx.port, token: ctx.token });
    if (!a.ok) return a;
    if (keyed && !secretsMatch(req.headers[PAGE_KEY_HEADER], ctx.pageKey))
      return {
        ok: false,
        status: 403,
        code: "BAD_PAGE_KEY",
        error: "this route needs the page key",
      };
    return { ok: true };
  };
  const owner = createOwnerSettingsRoutes({ ctx, repoRoot }); // the Owner controls section
  return {
    async handle(req, res) {
      if (await owner.handle(req, res)) return true;
      const path = (req.url ?? "").split("?")[0];
      const view = views[path];
      if (!view) return false;
      const m = req.method;
      if (m !== "GET" && m !== "POST") {
        sendJson(res, 405, { ok: false, code: "BAD_METHOD", error: "GET or POST" });
        return true;
      }
      const a = gate(req, m === "POST");
      if (!a.ok) {
        sendJson(res, a.status, { ok: false, code: a.code, error: a.error });
        return true;
      }
      try {
        if (m === "POST") {
          const b = await readJson(req, 16 * 1024);
          const folders = path === FOLDERS_SETTINGS_ROUTE;
          const shots = path === SCREENSHOTS_SETTINGS_ROUTE;
          const field = folders
            ? ["add", "remove", "reset"]
            : shots
              ? ["retention"]
              : ["wanProvider"];
          if (!b || !field.some((k) => Object.hasOwn(b, k))) {
            const want = `{ ${field.join(" | ")} }`;
            sendJson(res, 400, { ok: false, code: "BAD_JSON", error: `send ${want}` });
            return true;
          }
          if (shots) setScreenshotRetention(repoRoot, b.retention);
          else if (folders)
            setIgnoredFolders(repoRoot, { add: b.add, remove: b.remove, reset: b.reset === true });
          else writeWanProviderSetting(repoRoot, b.wanProvider);
        }
        sendJson(res, 200, { ok: true, ...view() });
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
