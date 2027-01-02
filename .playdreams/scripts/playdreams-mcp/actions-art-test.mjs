// The art group's pageless test tools (Phase 3): art_test_seam (a take's loop wrap through
// sprite-studio-seam.mjs, or an image's tile-edge wrap diff through jen-seam-check.mjs),
// art_test_alpha (sprite-studio-alpha.mjs's cut-out check plus jen-asset-qa-checks' halo ring; for a
// take, every clean frame and the matte review report) and art_test_size (art-direction.json's
// resolution targets). All in-process and read-only: decode, measure, return a verdict.mjs verdict
// plus numbers; file names travel inside { untrusted }.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { edgeHalo } from "../jen-asset-qa-checks.mjs";
import { alphaBBox } from "../jen-remove-bg.mjs";
import { seamCheck } from "../jen-seam-check.mjs";
import { ART_DIRECTION } from "../paths.mjs";
import { verifyAlpha } from "../sprite-studio-alpha.mjs";
import { seamBand } from "../sprite-studio-assets/seam-core.js";
import { matteReportFor } from "../sprite-studio-matte.mjs";
import { loadCleanFrames, seamScore, suggestLoop } from "../sprite-studio-seam.mjs";
import { absent, unverifiable, verdict } from "../verdict.mjs";
import {
  fail,
  IMAGE_PROPS,
  loadImage,
  repoOf,
  storeOf,
  TAKE_READ_PROPS,
  takeIds,
  takeRead,
} from "./art-test-input.mjs";
import { untrusted } from "./untrusted.mjs";

export const HALO_MAX = 0.05;
const closed = (properties) => ({ type: "object", properties, additionalProperties: false });
const RGB = closed({
  r: { type: "integer", minimum: 0, maximum: 255 },
  g: { type: "integer", minimum: 0, maximum: 255 },
  b: { type: "integer", minimum: 0, maximum: 255 },
});
const READ = { kind: "domain", scope: "read", paid: false, destructive: false, button: false };
const ANN = { annotations: { readOnlyHint: true } };

// `ids` may carry a checkoutId (takeRead): that checkout's clean set and rev.
function cleanOf(deps, ids) {
  try {
    return loadCleanFrames(storeOf(deps), ids);
  } catch (e) {
    throw fail(e.code === "NOT_FOUND" ? 404 : 400, e.code ?? "BAD_TAKE", e.message);
  }
}

function seamOfTake(deps, ids, order, workdir) {
  const { read, withRev } = takeRead(deps, ids, workdir);
  const { frames, rev } = cleanOf(deps, read);
  if (frames.length < 2)
    return {
      verdict: unverifiable("the take has fewer than two clean frames: no wrap to score"),
      ...withRev(rev),
    };
  const ord = order ?? frames.map((_, i) => i + 1);
  if (ord.some((n) => n > frames.length))
    throw fail(400, "BAD_ARGS", `order names a frame past ${frames.length}`);
  const score = seamScore(frames, ord);
  const band = seamBand(score);
  const v =
    band === "bad"
      ? verdict({
          status: "fail",
          checked: 1,
          of: 1,
          unit: "loop wrap(s)",
          reason: `seam ${score.toFixed(3)} is a visible break`,
        })
      : verdict({
          status: "pass",
          checked: 1,
          of: 1,
          unit: "loop wrap(s)",
          detail: `seam ${score.toFixed(3)} (${band})`,
        });
  const loop = { score, band, order: ord };
  return { verdict: v, ...ids, ...withRev(rev), loop, suggested: suggestLoop(frames) };
}

function alphaOf(image, { key, hard_edge_ok, opaque }) {
  const alpha = verifyAlpha(image, { requireTransparent: !opaque });
  const ok = alpha.ok || (hard_edge_ok && alpha.verdict === "hard-binary-edge");
  const halo = opaque
    ? { ring: 0, flagged: 0, fraction: 0 }
    : edgeHalo(image, { key: key ?? null });
  const problems = [];
  if (!ok) problems.push(alpha.failure);
  if (halo.fraction > HALO_MAX)
    problems.push(`${(halo.fraction * 100).toFixed(1)}% of the alpha edge is a fringe (halo)`);
  return { alpha: { verdict: alpha.verdict, checks: alpha.checks }, halo, problems };
}

function readTargets(repoRoot) {
  try {
    return JSON.parse(readFileSync(join(repoRoot, ART_DIRECTION), "utf8"))?.resolution ?? {};
  } catch {
    return null;
  }
}

export const ART_TEST_ACTIONS = [
  {
    name: "art_test_seam",
    ...READ,
    description:
      "Test a seam. A take (characterId, actionId, takeId, optional order) scores its loop wrap, last frame back to first (good < 0.05, bad > 0.12), and suggests the best loop. An image (artId or path) checks its tile edges wrap: mode tile = left/right and top/bottom, wrap = left/right only.",
    schema: closed({
      ...IMAGE_PROPS,
      ...TAKE_READ_PROPS,
      order: {
        type: "array",
        maxItems: 256,
        items: { type: "integer", minimum: 1, maximum: 9999 },
        description: "1-based clean-frame play order; default every frame",
      },
      mode: { type: "string", enum: ["tile", "wrap"], default: "tile" },
      max_ratio: { type: "number", minimum: 0.1, maximum: 10, default: 1.2 },
    }),
    ...ANN,
    handler: (args, deps) => {
      const ids = takeIds(args);
      if (ids) return seamOfTake(deps, ids, args.order, args.workdir);
      const { rel, img } = loadImage(repoOf(deps), args);
      if (img.width < 4 || img.height < 4)
        return { verdict: unverifiable(`the image is ${img.width}x${img.height}; needs 4x4`) };
      const { pairs, v } = seamCheck(img, args.mode, { maxRatio: args.max_ratio });
      const nums = pairs.map(({ pair, edgeDelta, baseline, ratio, seamless }) => ({
        pair,
        edgeDelta,
        baseline,
        ratio,
        seamless,
      }));
      return { verdict: v, mode: args.mode, pairs: nums, ...untrusted({ path: rel }) };
    },
  },
  {
    name: "art_test_alpha",
    ...READ,
    description:
      "Test a cut-out's alpha. An image (artId or path): transparent border, opaque interior, a soft antialiased edge, no key-colour or light fringe (halo). A take: every clean frame, plus the matte review (frames with no subject, components that vanish mid-clip). opaque: the asset is meant to be opaque; hard_edge_ok: binary alpha is intended (pixel art).",
    schema: closed({
      ...IMAGE_PROPS,
      ...TAKE_READ_PROPS,
      key: { ...RGB, description: "the background key colour, e.g. magenta" },
      opaque: { type: "boolean", default: false },
      hard_edge_ok: { type: "boolean", default: false },
    }),
    ...ANN,
    handler: (args, deps) => {
      const ids = takeIds(args);
      if (!ids) {
        const { rel, img } = loadImage(repoOf(deps), args);
        const r = alphaOf(img, args);
        const v = r.problems.length
          ? verdict({
              status: "fail",
              checked: 1,
              of: 1,
              unit: "image(s)",
              reason: r.problems.join("; "),
            })
          : verdict({
              status: "pass",
              checked: 1,
              of: 1,
              unit: "image(s)",
              detail: r.alpha.verdict,
            });
        return { verdict: v, alpha: r.alpha, halo: r.halo, ...untrusted({ path: rel }) };
      }
      const { read, withRev } = takeRead(deps, ids, args.workdir);
      const { frames, rev } = cleanOf(deps, read);
      if (!frames.length)
        return { verdict: unverifiable("the take has no clean frames"), ...ids, ...withRev(rev) };
      const per = frames.map((f, i) => ({ frame: i + 1, ...alphaOf(f, args) }));
      const report = matteReportFor(storeOf(deps), read);
      const blank = report.perFrame.filter((p) => p.componentCount === 0).map((p) => p.index + 1);
      const bad = per.filter((p) => p.problems.length);
      const reasons = [
        ...(bad.length
          ? [`${bad.length} frame(s) fail the alpha check: ${bad.map((b) => b.frame).join(", ")}`]
          : []),
        ...(blank.length ? [`frame(s) ${blank.join(", ")} have no subject`] : []),
        ...(report.disappearances.length
          ? [`${report.disappearances.length} component(s) vanish mid-clip`]
          : []),
      ];
      const n = frames.length;
      const v = reasons.length
        ? verdict({
            status: "fail",
            checked: n,
            of: n,
            unit: "frame(s)",
            reason: reasons.join("; "),
          })
        : verdict({ status: "pass", checked: n, of: n, unit: "frame(s)" });
      return {
        verdict: v,
        ...ids,
        ...withRev(rev),
        frames: per.map(({ frame, alpha, halo }) => ({
          frame,
          alpha: alpha.verdict,
          halo: halo.fraction,
        })),
        matte: {
          blank,
          disappearances: report.disappearances.length,
          worstFirst: report.worstFirst.slice(0, 8),
        },
      };
    },
  },
  {
    name: "art_test_size",
    ...READ,
    description:
      "Test an image's size against art-direction.json's resolution: target tile (tileSize) or player (playerSize). match canvas compares the PNG's own size exactly; match subject compares the visible pixels' bounding box within tolerance (a fraction, default 0.1).",
    schema: closed({
      ...IMAGE_PROPS,
      target: { type: "string", enum: ["tile", "player"] },
      match: { type: "string", enum: ["canvas", "subject"], default: "canvas" },
      tolerance: { type: "number", minimum: 0, maximum: 0.5, default: 0.1 },
    }),
    ...ANN,
    handler: (args, deps) => {
      const repoRoot = repoOf(deps);
      const { rel, img } = loadImage(repoRoot, args);
      const key = args.target === "tile" ? "tileSize" : "playerSize";
      const pair = readTargets(repoRoot)?.[key];
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        !pair.every((n) => Number.isInteger(n) && n > 0)
      )
        return {
          verdict: absent(`art-direction.json declares no resolution.${key}`),
          ...untrusted({ path: rel }),
        };
      const expected = { width: pair[0], height: pair[1] };
      let actual = { width: img.width, height: img.height };
      let tol = 0;
      if (args.match === "subject") {
        const box = alphaBBox(img.data, img.width, img.height);
        if (!box) return { verdict: unverifiable("the image has no visible pixels"), expected };
        actual = { width: box.maxX - box.minX + 1, height: box.maxY - box.minY + 1 };
        tol = args.tolerance;
      }
      const off = (a, e) => Math.abs(a - e) > e * tol;
      const wrong = off(actual.width, expected.width) || off(actual.height, expected.height);
      const said = `${actual.width}x${actual.height} vs ${key} ${expected.width}x${expected.height}`;
      const v = wrong
        ? verdict({ status: "fail", checked: 1, of: 1, unit: "image(s)", reason: said })
        : verdict({ status: "pass", checked: 1, of: 1, unit: "image(s)", detail: said });
      return {
        verdict: v,
        target: args.target,
        match: args.match,
        expected,
        actual,
        ...untrusted({ path: rel }),
      };
    },
  },
];
