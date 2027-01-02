// Child process for lib/vite-resolve.mjs: load the PROTOTYPE'S OWN Vite and resolve its real config
// the way `vite dev` would, then print { envPrefix, envDir, define, exposed } as JSON on stdout.
// It runs with a SCRUBBED environment (no secret ever reaches it). Values it prints travel over the
// pipe to the guard, which compares them against secret values and prints key NAMES only.
//   node vite-resolve-child.mjs <dir> <mode> <repo root: the highest node_modules searched> <serve|build>
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const out = (o) => process.stdout.write(JSON.stringify(o));

async function main(dir, mode, stopAt, command = "serve") {
  // <dir>/node_modules/vite, then each ancestor's, up to and including `stopAt` (the repo root).
  let pkgPath = null;
  for (let d = dir; ; d = dirname(d)) {
    const p = join(d, "node_modules", "vite", "package.json");
    if (existsSync(p)) {
      pkgPath = p;
      break;
    }
    if (d === stopAt || dirname(d) === d) break;
  }
  if (!pkgPath) {
    out({ absent: true });
    return;
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  const dot = pkg.exports?.["."];
  const viteEntry =
    typeof dot === "string"
      ? dot
      : (dot?.import?.default ?? dot?.import ?? dot?.default ?? pkg.module);
  try {
    const vite = await import(pathToFileURL(join(dirname(pkgPath), viteEntry)).href);
    const c = await vite.resolveConfig(
      { root: dir, mode, logLevel: "silent" },
      command, // the operation the harness will actually run: a config may branch on it
      mode,
      mode,
    );
    const envPrefix = [].concat(c.envPrefix ?? "VITE_");
    const envDir = c.envDir === false ? null : (c.envDir ?? dir);
    const define = {};
    for (const [k, v] of Object.entries(c.define ?? {}))
      define[k] = typeof v === "string" ? v : JSON.stringify(v);
    const exposed = envDir ? vite.loadEnv(mode, envDir, envPrefix) : {};
    out({ envPrefix, envDir, define, exposed });
  } catch {
    out({ error: true }); // never the message: a config error can quote a value
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main(...process.argv.slice(2));
