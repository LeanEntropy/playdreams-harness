// PreToolUse core: the DECIDABLE web rules, made structural instead of prose (doctrine #8).
// Five rules, one pure `decide(payload, opts)`. Four are ADVISORY (warn, never block); the
// harness-dependency rule blocks from day one because it is unambiguous.
//
//   wall-clock          WARN   Date.now / performance.now / new Date under src/game|systems
//   per-frame-alloc     WARN   `new X(`, array/object literal inside a per-frame function BODY
//   gpu-dispose         WARN   a module that creates a GPU resource and never mentions dispose
//   harness-deps        BLOCK  a dependency added to the HARNESS root package.json
//   file-size           WARN   a web src file over the line threshold (review trigger, not a rule)
//
// This file is the ADAPTER — allowlist, thresholds, message shaping, the block/warn contract and
// the CLI. The pure detectors live in web-rule-detectors.mjs and are re-exported here so a caller
// (and the test) has one import surface. Fails open throughout: every detector is wrapped, and an
// exception yields no finding rather than a spurious deny.
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  dependencyFindings,
  disposeFindings,
  fileSizeFindings,
  HARNESS_ALLOWED_DEV_DEPS,
  perFrameAllocFindings,
  slash,
  stripNonCode,
  wallClockFindings,
} from "./web-rule-detectors.mjs";

export {
  dependencyFindings,
  disposeFindings,
  fileSizeFindings,
  HARNESS_ALLOWED_DEV_DEPS,
  isWebSrc,
  perFrameAllocFindings,
  perFrameBodies,
  stripNonCode,
  wallClockFindings,
} from "./web-rule-detectors.mjs";

// Files whose wall-clock read is sanctioned. `src/core/loop.ts` is the rAF loop, the one
// legitimate consumer. `src/systems/virtualStick.ts` reads performance.now() in BOTH shipped
// templates to tell a tap from a drag; that value is an input affordance and never reaches
// sim.step(), so gating on it would make the rule red on stock code from the first run.
export const DEFAULT_ALLOWLIST = ["src/core/loop.ts", "src/systems/virtualStick.ts"];

export const DEFAULT_THRESHOLDS = { fileLines: 250 };

// The four content rules as {detect, message}: each yields findings over comment/string-stripped
// source, and turns a non-empty list into one advisory paragraph.
const at = (f) => `line ${f.line}`;
const CONTENT_RULES = [
  {
    id: "wall-clock",
    detect: (c) => wallClockFindings(c.path, c.code),
    message: (f) =>
      `WARN (wall-clock): ${f.map((x) => `${x.text} at ${at(x)}`).join(", ")} in gameplay code.\n` +
      "  Gameplay must run off the fixed clock and the seeded RNG only — a wall-clock read makes a\n" +
      "  same-seed replay diverge and defeats the determinism invariant. Read time from the sim step.",
  },
  {
    id: "per-frame-alloc",
    detect: (c) => perFrameAllocFindings(c.path, c.code),
    message: (f) =>
      `WARN (per-frame-alloc): ${f.length} allocation(s) inside per-frame function bodies — ${f
        .slice(0, 6)
        .map((x) => `${x.kind} in ${x.fn}() ${at(x)}`)
        .join(", ")}${f.length > 6 ? ", ..." : ""}.\n` +
      "  Per-frame allocation feeds the GC and shows up as a hitch. Hoist it to a pooled field.\n" +
      "  ADVISORY and false-positive-prone: it cannot know the function is really called per frame.",
  },
  {
    id: "gpu-dispose",
    detect: (c) => disposeFindings(c.path, c.code),
    message: (f) =>
      `WARN (gpu-dispose): this module creates ${f.length} GPU resource(s) (${f.slice(0, 4).map(at).join(", ")}) and never mentions dispose().\n` +
      "  Nothing on the GPU is garbage-collected — geometries, materials and textures leak until the\n" +
      "  context is lost. Give the owner a dispose() that releases what it created.",
  },
  {
    id: "file-size",
    detect: (c) => fileSizeFindings(c.path, c.raw, c.isFullFile, c.thresholds),
    message: (f) =>
      `WARN (file-size): ${f[0].lines} lines, over the ${f[0].limit}-line review threshold.\n` +
      "  A review trigger, not a rule: consider splitting into independently ownable modules.",
  },
];

export function decide(payload, opts = {}) {
  const { allowlist = DEFAULT_ALLOWLIST, thresholds = DEFAULT_THRESHOLDS, fsLike, existing } = opts;
  const ti = payload?.tool_input ?? {};
  const path = slash(ti.file_path ?? "");
  const raw = ti.content ?? ti.new_string ?? "";
  if (!path || !raw) return { block: false };
  const guard = (fn) => {
    try {
      return fn() ?? [];
    } catch {
      return [];
    }
  };

  const blocks = [];
  const warns = [];
  for (const d of guard(() => dependencyFindings(path, raw, { fsLike, existing }))) {
    if (d.level === "block")
      blocks.push(
        `BLOCKED (harness-deps): "${d.name}" would be added to the HARNESS root package.json.\n` +
          `  The harness is zero-dependency by construction — its only devDependency is ${HARNESS_ALLOWED_DEV_DEPS.join(", ")}.\n` +
          "  A runtime dep here ships to every installed project and breaks the offline/no-install posture.\n" +
          "  Put it in the PROTOTYPE's package.json (Playwright already resolves from there), or vendor it.",
      );
    else
      warns.push(
        `WARN (harness-deps): "${d.name}" added to ${d.field} of a ${d.where} — it ships to every project that clones the template.`,
      );
  }

  if (!allowlist.some((a) => path.endsWith(slash(a)))) {
    const ctx = {
      path,
      raw,
      thresholds,
      code: guard(() => [stripNonCode(raw)])[0] ?? "",
      isFullFile: payload?.tool_name === "Write" && typeof ti.content === "string",
    };
    for (const rule of CONTENT_RULES) {
      const found = guard(() => rule.detect(ctx));
      if (found.length) warns.push(guard(() => [rule.message(found)])[0] ?? "");
    }
  }

  if (blocks.length) return { block: true, reason: blocks.join("\n\n") };
  const text = warns.filter(Boolean).join("\n\n");
  return text ? { block: false, warn: true, reason: text } : { block: false };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const d = decide(await readStdinJson());
  if (d.block) {
    writeDeny(d.reason);
    process.exit(0);
  }
  if (d.warn && d.reason) process.stderr.write(`${d.reason}\n`);
  process.exit(0);
}
