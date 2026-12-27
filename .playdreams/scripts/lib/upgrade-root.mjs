// upgrade-root — which project /upgrade-engine works on. A Claude session keeps CLAUDE_PROJECT_DIR on the
// folder it was opened in, so after a `cd` into a Git worktree it still names the main checkout. When the
// two differ nothing is guessed: the command stops and prints both ways to run it.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { mainCheckout } from "./worktree-main.mjs";

const hasHarness = (dir) => existsSync(join(dir, ".playdreams", "config.json"));

function samePlace(a, b) {
  const real = (p) => {
    let out = resolve(p);
    try {
      out = realpathSync.native(out);
    } catch {
      /* not there: compared as spelled */
    }
    return process.platform === "win32" ? out.toLowerCase() : out;
  };
  return real(a) === real(b);
}

/** The nearest folder with a harness from `cwd` up to `top` (its Git checkout), or null. */
function harnessAbove(cwd, top) {
  for (let at = resolve(cwd); ; at = dirname(at)) {
    if (hasHarness(at)) return at;
    if ((top && samePlace(at, top)) || dirname(at) === at) return null;
  }
}

const command = (dir) =>
  `  node "${join(dir, ".playdreams/scripts/upgrade-engine.mjs").replaceAll("\\", "/")}" --project "${dir.replaceAll("\\", "/")}"`;

/** → { root } or { stop }. `session`: CLAUDE_PROJECT_DIR; `project`: the --project value. */
export function upgradeRoot({ cwd, session, project }) {
  if (project) {
    const root = resolve(cwd, project);
    return hasHarness(root) ? { root } : { stop: `no harness in ${root} (--project)` };
  }
  const checkout = mainCheckout(cwd)?.checkout ?? null;
  const here = harnessAbove(cwd, checkout);
  if (!session) return { root: here ?? resolve(cwd) };
  const home = resolve(session);
  if (here) {
    if (samePlace(here, home)) return { root: home };
    if (!hasHarness(home)) return { root: here };
    return {
      stop: `this was started in ${here}, but the Claude session was opened in ${home}. Nothing was changed. Add your version and flags to one of these:\n${command(here)}\n${command(home)}`,
    };
  }
  const homeCheckout = mainCheckout(home)?.checkout;
  if (checkout && !(homeCheckout && samePlace(checkout, homeCheckout)))
    return {
      stop: `this was started in ${checkout}, which holds no harness, and the Claude session was opened in ${home}. Nothing was changed. To work on that project, add your version and flags to:\n${command(home)}`,
    };
  return { root: home };
}
