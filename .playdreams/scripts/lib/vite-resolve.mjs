// Resolve a prototype's REAL Vite config with the prototype's own Vite (lib/vite-resolve-child.mjs),
// in a child whose environment has every secret scrubbed. Returns:
//   null                       Vite is not installed for this prototype (caller fails closed)
//   { error: true }            Vite is installed but the config did not resolve (caller refuses)
//   { envPrefix, envDir, define, exposed }
// and checks a resolved config: every prefix non-empty and unable to match a secret name, envDir
// inside the prototype, and no define value or exposed variable that is a secret or carries one.
import { existsSync } from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "./env-child.mjs";
import { judgeKnown } from "./secret-shapes.mjs";
import { escapesDir } from "./win-cmd.mjs";

const CHILD = fileURLToPath(new URL("./vite-resolve-child.mjs", import.meta.url));

// Vite is looked for in <dir>/node_modules and each ancestor's node_modules up to the nearest git
// root (a workspace hoists it there) — never above it, so an unrelated Vite elsewhere on the machine
// is not picked up.
function repoRoot(dir) {
  for (let d = dir; ; d = nodePath.dirname(d)) {
    if (existsSync(nodePath.join(d, ".git"))) return d;
    if (nodePath.dirname(d) === d) return dir;
  }
}

export function resolveViteConfig(dir, mode, { scrub = [], command = "serve" } = {}) {
  if (!existsSync(dir)) return null;
  const r = spawnSync(process.execPath, [CHILD, dir, mode, repoRoot(dir), command], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120000,
    keepEnv: [],
    scrub,
  });
  try {
    const o = JSON.parse(r.stdout);
    return o.absent ? null : o;
  } catch {
    return { error: true };
  }
}

// `forms(v)` gives every encoding of a secret value worth seeking (env-client-guard's encodedForms).
export function checkResolvedVite(resolved, dir, { names, values, forms }) {
  const findings = [];
  const flag = (key, file, reason, about) => findings.push({ key, file, reason, ...about });
  if (resolved.error) {
    flag("vite.config", "vite.config", "Vite could not resolve the config — refused (fail-closed)");
    return findings;
  }
  for (const p of resolved.envPrefix ?? [])
    if (typeof p !== "string" || p.length < 2)
      flag(
        "envPrefix",
        "vite.config",
        "an empty or one-character envPrefix exposes almost everything",
      );
    else if ([...names].some((n) => n.startsWith(p)))
      flag("envPrefix", "vite.config", `envPrefix "${p}" matches a secret's name`);
  const envDir = resolved.envDir;
  const rel = envDir ? nodePath.relative(dir, envDir) : "";
  if (envDir && escapesDir(rel)) flag("envDir", "vite.config", "envDir is outside the prototype");
  const carries = (s) => values.find(([, v]) => forms(v).some((f) => String(s).includes(f)));
  for (const [k, v] of Object.entries(resolved.define ?? {})) {
    const hit = carries(v);
    if (hit)
      flag("define", "vite.config", `define ${k} carries the value of ${hit[0]}`, {
        secret: hit[0],
      });
  }
  for (const [k, v] of Object.entries(resolved.exposed ?? {})) {
    const hit = carries(v);
    if (names.has(k))
      flag(k, "the resolved Vite env", `exposes the secret ${k}`, {
        secret: k,
        level: judgeKnown(k, v),
      });
    else if (hit)
      flag(k, "the resolved Vite env", `resolves to the value of ${hit[0]}`, { secret: hit[0] });
  }
  return findings;
}
