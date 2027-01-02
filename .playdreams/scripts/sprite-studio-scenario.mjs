#!/usr/bin/env node
// Run one named browser scenario against a fresh deterministic scratch harness project under the
// project's .playdreams/var/tmp, and print one verdict line per phase. `unverifiable` (no browser) is never a pass: the
// exit code follows the worst phase, and a task is done only when every phase passes.
//
//   node .playdreams/scripts/sprite-studio-scenario.mjs <name> [--dir <abs>]
import "./lib/script-run.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "./lib/env-child.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { projectTempFile } from "./lib/project-tmp.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { capture } from "./sprite-studio-capture.mjs";
import { installHelpers, SCENARIOS } from "./sprite-studio-scenarios.mjs";
import { EXIT, line, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "sprite-studio-scenario";
const HERE = dirname(fileURLToPath(import.meta.url));
const RANK = ["pass", "absent", "unverifiable", "fail"];

async function main() {
  const argv = process.argv.slice(2);
  const name = argv[0];
  if (!SCENARIOS[name]) {
    console.error(
      `usage: node .playdreams/scripts/${TOOL}.mjs <${Object.keys(SCENARIOS).join(" | ")}> [--dir <abs>]`,
    );
    process.exit(1);
  }
  loadEnvOrExit(repoRootFrom(import.meta.url));
  const at = argv.indexOf("--dir");
  const dir = at >= 0 ? resolve(argv[at + 1]) : projectTempFile(`sprite-studio-scenario-${name}`);
  let ctx;
  try {
    ctx = await SCENARIOS[name].fixture(dir);
  } catch (e) {
    // A box without ffmpeg or git cannot build the fixture; that is unverifiable, never a pass.
    console.error(line(TOOL, unverifiable(e.message)));
    process.exit(EXIT.unverifiable);
  }
  console.log(`[${TOOL}] scratch harness project: ${ctx.repo}`);
  let worst = "pass";
  for (const phase of SCENARIOS[name].phases(ctx)) {
    let v;
    if (phase.node) {
      const r = spawnSync(process.execPath, [join(HERE, phase.node[0]), ...phase.node.slice(1)], {
        encoding: "utf8",
        windowsHide: true,
      });
      process.stdout.write(r.stdout ?? "");
      process.stderr.write(r.stderr ?? "");
      const status = Object.keys(EXIT).find((k) => EXIT[k] === r.status) ?? "fail";
      v =
        status === "pass"
          ? verdict({ status, checked: 1, of: 1, unit: "run(s)" })
          : verdict({ status, reason: `${phase.node[0]} exited ${r.status}` });
    } else {
      v = (await capture({ repoRoot: ctx.repo, setup: installHelpers, ...phase })).verdict;
    }
    console.log(line(`${TOOL}:${phase.label ?? phase.node[0]}`, v));
    if (RANK.indexOf(v.status) > RANK.indexOf(worst)) worst = v.status;
  }
  process.exit(EXIT[worst]);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await main();
}
