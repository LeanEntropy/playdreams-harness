// POST /api/capture (Phase 3): a tab's answer to a `capture-request` (studio_screenshot,
// art_test_play). The page composes the PNG itself (canvas) and posts it base64 with what it
// measured. Same gate as the other page routes (token, exact Host and Origin, JSON, x-pd-generation);
// the body is bounded, the PNG checked (signature, size, dimensions) before the waiting tool sees it,
// and an answer only matches a pending request of the tab that was asked. The route writes nothing:
// the tool handler writes the file under .playdreams/var/screenshots/studio/.
import { checkRequest } from "../sprite-studio-auth.mjs";
import { MAX_PNG_BYTES, pngProblem } from "./capture-store.mjs";
import { isTabId } from "./link-hub.mjs";
import { GEN_HEADER, sendJson } from "./live-stream.mjs";

export const CAPTURE_ROUTE = "/api/capture";
export const MAX_CAPTURE_BODY = Math.ceil((MAX_PNG_BYTES * 4) / 3) + 256 * 1024;
export const MAX_INTERVALS = 4000;
const REQUEST_RE = /^cr_[0-9a-f]{16}$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const deny = (res, status, code, error) => sendJson(res, status, { ok: false, code, error });
const num = (v, max) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null;

function readBody(req, max) {
  return new Promise((resolve) => {
    const parts = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size <= max) parts.push(c);
    });
    req.on("end", () => {
      if (size > max) return resolve({ tooLarge: true });
      try {
        const v = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
        resolve(v && typeof v === "object" && !Array.isArray(v) ? { body: v } : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

/** The validated answer, or { problem } naming the first thing wrong with it. */
export function parseCaptureAnswer(b) {
  if (typeof b.requestId !== "string" || !REQUEST_RE.test(b.requestId))
    return { problem: "a capture answer needs its requestId" };
  if (!isTabId(b.tabId)) return { problem: "a capture answer needs its tabId" };
  const out = { requestId: b.requestId, tabId: b.tabId };
  if (typeof b.error === "string") out.error = b.error.slice(0, 500);
  else {
    if (typeof b.png !== "string" || !B64_RE.test(b.png)) return { problem: "png must be base64" };
    const png = Buffer.from(b.png, "base64");
    const problem = pngProblem(png);
    if (problem) return { problem, code: "BAD_PNG" };
    out.png = png;
  }
  const vp = b.viewport;
  if (vp && typeof vp === "object")
    out.viewport = { w: num(vp.w, 100000), h: num(vp.h, 100000), dpr: num(vp.dpr, 16) };
  if (Array.isArray(b.intervals))
    out.intervals = b.intervals
      .slice(0, MAX_INTERVALS)
      .map((v) => num(v, 60000))
      .filter((v) => v !== null);
  out.fps = num(b.fps, 240);
  out.domText = b.domText !== false;
  out.frames = Number.isInteger(b.frames) && b.frames >= 0 && b.frames <= 10000 ? b.frames : null;
  return { answer: out };
}

/** createCaptureRoutes({ ctx, hub }) → { handle(req, res) → Promise<boolean> }. */
export function createCaptureRoutes({ ctx, hub }) {
  return {
    async handle(req, res) {
      if ((req.url ?? "").split("?")[0] !== CAPTURE_ROUTE || req.method !== "POST") return false;
      const a = checkRequest(req, { port: ctx.port, token: ctx.token });
      if (!a.ok) {
        deny(res, a.status, a.code, a.error);
        return true;
      }
      if (req.headers[GEN_HEADER] !== String(ctx.generation)) {
        deny(res, 409, "STALE_GENERATION", "this host serves another generation");
        return true;
      }
      const r = await readBody(req, MAX_CAPTURE_BODY);
      if (r.tooLarge) deny(res, 413, "TOO_LARGE", "the capture is too large");
      else if (!r.body) deny(res, 400, "BAD_JSON", "the body must be a JSON object");
      else {
        const p = parseCaptureAnswer(r.body);
        if (p.problem) deny(res, 400, p.code ?? "BAD_CAPTURE", p.problem);
        else sendJson(res, 200, { ok: true, matched: hub.resolveCapture(p.answer) });
      }
      return true;
    },
  };
}
