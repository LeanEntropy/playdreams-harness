// tool-health — the one verdict on an EXISTING install of a tracked tool (resolveInstalled's hit),
// shared by status, preflight, the banner, the launcher and install (plan E2):
//   ok            dependencies resolve; version at or above any security floor
//   broken        a declared dependency (or a registry extraDeps name) does not resolve
//   unsafe        version known and below the tool's `security.floor`
//   unverifiable  a PATH command (no package dir, no version), an unreadable package.json, or a
//                 version that cannot be compared against a floor
// Precedence: unsafe > broken > unverifiable > ok. `broken` is a lookup heuristic (a launcher must
// never refuse on it); `unsafe` is a fact (a known version under a published floor).
// File reads only, no spawn (lib/pkg-closure.mjs): safe on the SessionStart path.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { TOOLS } from "../tool-registry.mjs";
import { parseVersion } from "../tool-versions.mjs";
import { missingDeps } from "./pkg-closure.mjs";
import { belowFloor } from "./tool-release.mjs";

export const INSTALL_FIX = "run: node .playdreams/scripts/tool-currency.mjs install";

/** The node_modules dir that holds the package at `dir` (its name's segments stripped). */
export function holdingDir(dir, pkg) {
  let d = nodePath.resolve(dir);
  for (const _ of String(pkg ?? "").split("/")) d = nodePath.dirname(d);
  return d;
}

/**
 * The health of `hit` for registry entry `tool`.
 * → { status, reasons: [line], fix: "" | how to repair, missing?: [dep] }.
 * `stopAt` overrides the lookup root (default: the node_modules dir holding the package).
 */
export function toolHealth(tool, hit, { fs = nodeFs, stopAt } = {}) {
  const name = tool?.name ?? tool?.pkg ?? "tool";
  if (!hit)
    return { status: "unverifiable", reasons: [`${name}: not installed`], fix: INSTALL_FIX };
  if (hit.from === "path" || !hit.dir)
    return {
      status: "unverifiable",
      reasons: [`${name}: PATH command — its dependencies and version cannot be read`],
      fix: "",
    };
  let missing;
  try {
    missing = missingDeps(hit.dir, {
      stopAt: stopAt ?? holdingDir(hit.dir, hit.pkg ?? tool?.pkg),
      extra: tool?.extraDeps,
      fs,
    });
  } catch {
    return {
      status: "unverifiable",
      reasons: [`${name}: package.json unreadable at ${hit.dir}`],
      fix: "",
    };
  }
  const floor = tool?.security?.floor;
  const brokenLine = missing.length ? `install broken (missing ${missing.join(", ")})` : null;
  if (floor && belowFloor(tool, hit.version)) {
    const adv = tool.security.advisory ? `, ${tool.security.advisory}` : "";
    return {
      status: "unsafe",
      reasons: [
        `${name} ${hit.version} is below the security floor ${floor}${adv}`,
        ...(brokenLine ? [`${name}: ${brokenLine}`] : []),
      ],
      fix: `${INSTALL_FIX} (installs ${tool.pkg} ${floor} or newer)`,
      missing,
    };
  }
  if (brokenLine)
    return { status: "broken", reasons: [`${name}: ${brokenLine}`], fix: INSTALL_FIX, missing };
  if (floor && !(hit.version && parseVersion(tool.parser, String(hit.version))))
    return {
      status: "unverifiable",
      reasons: [`${name}: version unknown — cannot check the security floor ${floor}`],
      fix: "",
      missing,
    };
  return { status: "ok", reasons: [], fix: "", missing };
}

/** The registry entry for an npm package name (the launcher knows only `--pkg`), or a bare stub. */
export const toolForPkg = (pkg) =>
  Object.values(TOOLS).find((t) => t.pkg === pkg) ?? { pkg, name: pkg };

/**
 * The launcher's verdict for a resolved `--pkg` hit (E2): { refuse: message } on unsafe (exit 1,
 * nothing spawned), { warn: line } on broken (it still starts), {} otherwise (a PATH command too).
 */
export function launchHealth(pkg, hit, { fs = nodeFs } = {}) {
  if (!hit || hit.from === "path") return {};
  const h = toolHealth(toolForPkg(pkg), hit, { fs });
  if (h.status === "unsafe")
    return {
      refuse: [`${h.reasons.join("; ")} — refusing to start it; ${h.fix}`, toolForPkg(pkg).optOut]
        .filter(Boolean)
        .join(". "),
    };
  if (h.status === "broken") return { warn: `${h.reasons[0]} — starting anyway; ${h.fix}` };
  return {};
}
