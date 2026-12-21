// The frame picker's HTTP surface: ONE gate, then one small module per resource. Dispatched BEFORE
// sprite-studio-api.mjs, which answers 404 for every path under the prefix it does not own. A path
// this module does not own is DECLINED — false returned, nothing written.
//
// Segments are never decoded: every segment a route matches is a literal, an ID_RE id or a canonical
// take id, all URL-unreserved, so the raw and the parsed path cannot disagree for anything served.
// EVERY route passes checkRequest; the shell bootstrap is the system's one exemption, elsewhere.
import { API_PREFIX } from "./sprite-studio-api.mjs";
import { route as approveRoute } from "./sprite-studio-api-approve.mjs";
import { route as exportRoute } from "./sprite-studio-api-export.mjs";
import { route as framesRoute } from "./sprite-studio-api-frames.mjs";
import { route as generateRoute } from "./sprite-studio-api-generate.mjs";
import { parseIfMatch, safeMessage, sendError, sendJson } from "./sprite-studio-api-http.mjs";
import { route as openRoute } from "./sprite-studio-api-open.mjs";
import { route as selectionRoute } from "./sprite-studio-api-selection.mjs";
import { route as spriteRoute } from "./sprite-studio-api-sprite.mjs";
import { route as suggestRoute } from "./sprite-studio-api-suggest.mjs";
import { route as takesRoute } from "./sprite-studio-api-takes.mjs";
import { UPLOAD_ROUTE, UPLOAD_TYPES, route as uploadRoute } from "./sprite-studio-api-upload.mjs";
import { checkRequest } from "./sprite-studio-auth.mjs";

export { UPLOAD_ROUTE, UPLOAD_TYPES };
export const PICKER_PATHS =
  /^(takes($|\/)|generate$|job\/|frames\/|selection\/|suggest\/|upload\/|sheet\/|export\/|open\/|sprite($|\/))/;
// Resource modules in dispatch order. Each returns false for a request it does not own. `takesRoute`
// (GET takes, one segment) and `approveRoute` (POST takes/<c>/<a>/<t>/approve, five segments) never
// overlap, so their order is free.
export const RESOURCES = [
  takesRoute,
  approveRoute,
  generateRoute,
  framesRoute,
  selectionRoute,
  suggestRoute,
  uploadRoute,
  exportRoute,
  openRoute,
  spriteRoute,
];

export async function handlePickerApi(req, res, ctx) {
  const cfg = ctx ?? {};
  const rawPath = (typeof req?.url === "string" ? req.url : "").split("#")[0].split("?")[0];
  if (!rawPath.startsWith(API_PREFIX)) return false;
  const rest = rawPath.slice(API_PREFIX.length);
  if (!PICKER_PATHS.test(rest)) return false;
  const method = typeof req.method === "string" ? req.method.toUpperCase() : "";
  const isUpload = UPLOAD_ROUTE?.test(rest) && method === "POST";
  const gate = checkRequest(req, {
    port: cfg.port,
    token: cfg.token,
    allowContentTypes: isUpload ? UPLOAD_TYPES : ["application/json"],
  });
  if (!gate.ok) {
    sendJson(res, gate.status, {
      ok: false,
      code: gate.code,
      error: safeMessage(gate.code, gate.error, cfg),
    });
    return true;
  }
  try {
    const route = { method, segs: rest.split("/"), ifMatchRev: parseIfMatch(req.headers) };
    for (const handle of RESOURCES) if (await handle(req, res, cfg, route)) return true;
    sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "no route for that request" });
  } catch (e) {
    sendError(res, e, cfg);
  }
  return true;
}
