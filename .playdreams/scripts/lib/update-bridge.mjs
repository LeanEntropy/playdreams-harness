// The updater installed in a project is always the OLD release's. It fetches the new release, checks it,
// and then imports this release's install-into.mjs, whose first own import is this file. When that happens
// during an update, this file starts the NEW updater (lib/update-flow.mjs), waits for it, and ends the
// old one with its exit code. In every other case importing it does nothing.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { recover, resultLines } from "../../hooks/update-recover.mjs";
import { spawnSync } from "./env-child.mjs";

const { argv: words, env } = process; // destructured: this module is not a CLI
const SCRIPT = /^(.*)[\\/]\.playdreams[\\/]scripts[\\/]update-harness\.mjs$/;
const same = (a, b) => {
  const real = (p) => nodeFs.realpathSync.native(p).toLowerCase();
  return real(a) === real(b);
};

/** The project to update, or null when this import is not the middle of an update. */
export function takesOver({ here, script, argv, env }) {
  if (env.PD_UPDATE_TAKEOVER || !argv.some((a) => a === "--resolve" || a === "--dry-run"))
    return null;
  if (!nodePath.basename(here).startsWith("pd-update-")) return null;
  const root = SCRIPT.exec(script ?? "")?.[1];
  return root && !same(root, here) ? root : null;
}

function handOver(here, argv) {
  const root = process.cwd();
  const refused = ["--force", "--adopt-all"].filter((f) => argv.includes(f));
  if (refused.length) {
    console.log(
      `[update] STOPPED: ${refused.join(" and ")} would overwrite your own changes. Nothing was changed. Run it again without: node .playdreams/scripts/update-harness.mjs --resolve`,
    );
    return 11;
  }
  console.log("[update] The new version's updater takes over.");
  const flow = nodePath.join(here, ".playdreams/scripts/lib/update-flow.mjs");
  const r = spawnSync(process.execPath, [flow, "--stage", here, ...argv], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
    harnessChild: true,
    env: { ...env, PD_UPDATE_TAKEOVER: "1" },
  });
  if (r.status !== null) return r.status;
  console.log("[update] The update was cut off.");
  const back = recover(root);
  const lines = resultLines(back, "The update was taken back");
  console.log(lines.length ? lines.join("\n") : "[update] Nothing in the project was changed.");
  return back ? 13 : 12;
}

const here = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../../..");
const argv = words.slice(2);
let code = null;
try {
  if (takesOver({ here, script: words[1], argv, env })) code = handOver(here, argv);
} catch (e) {
  console.log(`[update] STOPPED: the new updater did not start (${e.message}).`);
  code = 12;
}
if (code !== null) {
  // The old updater's own clean-up never runs after an exit.
  try {
    nodeFs.rmSync(here, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    const lock = nodePath.join(process.cwd(), ".playdreams/var/tool-currency/update.lock");
    if (JSON.parse(nodeFs.readFileSync(lock, "utf8")).pid === process.pid) nodeFs.rmSync(lock);
  } catch {
    /* scratch: the next update clears it */
  }
  process.exit(code);
}
