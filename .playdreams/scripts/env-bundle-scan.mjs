#!/usr/bin/env node
// env-bundle-scan — look for resolved SECRET values (8+ characters; raw, JSON-escaped, base64/base64url or URI-encoded) in any build
// output: a Godot Web export, a Unity WebGL build, a hand-run Vite build. Prints `KEY  relative/file`
// lines, never a value. Verdict exits: 0 clean, 1 leak, 2 nothing to scan or nothing to look for,
// 3 when a declared publisher file is missing.
//   node .playdreams/scripts/env-bundle-scan.mjs <build-dir> [--root <project>]
import "./lib/script-run.mjs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { scanBuildOutput } from "./lib/env-client-guard.mjs";
import { EnvConfigError, resolveEnv } from "./lib/env-layers.mjs";
import { absent, report, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "env-bundle-scan";
const UNIT = "file(s)";

export function scanCli(argv, { out = (s) => process.stdout.write(`${s}\n`) } = {}) {
  const ri = argv.indexOf("--root");
  const root = ri >= 0 ? argv[ri + 1] : process.cwd();
  const rootValueAt = ri >= 0 ? ri + 1 : -1;
  const dir = argv.find((a, i) => !a.startsWith("--") && i !== rootValueAt);
  if (!dir)
    return report(
      TOOL,
      absent("usage: env-bundle-scan.mjs <build-dir> [--root <project>]", { unit: UNIT }),
    );
  let result;
  try {
    result = resolveEnv({ root, warn: () => {} });
  } catch (e) {
    if (!(e instanceof EnvConfigError)) throw e;
    return report(
      TOOL,
      e.status === "absent"
        ? absent(e.message, { unit: UNIT })
        : verdict({ status: "fail", reason: e.message, unit: UNIT }),
    );
  }
  const s = scanBuildOutput({ result, outDir: nodePath.resolve(dir) });
  for (const f of s.findings) out(`${f.key}  ${f.file}`);
  if (!s.filesScanned)
    return report(TOOL, unverifiable(`no text, map or wasm files under ${dir}`, { unit: UNIT }));
  if (!s.valuesSought)
    return report(
      TOOL,
      unverifiable("no secret value of 8+ characters is resolved here — nothing to look for", {
        unit: UNIT,
      }),
    );
  const n = s.filesScanned;
  if (s.findings.length)
    return report(
      TOOL,
      verdict({
        status: "fail",
        checked: n,
        of: n,
        unit: UNIT,
        reason: `${s.findings.length} secret value occurrence(s) — key names above`,
      }),
    );
  return report(
    TOOL,
    verdict({
      status: "pass",
      checked: n,
      of: n,
      unit: UNIT,
      detail: `${s.valuesSought} secret value form(s) sought`,
    }),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(scanCli(process.argv.slice(2)));
