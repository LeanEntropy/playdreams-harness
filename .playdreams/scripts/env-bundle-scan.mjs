#!/usr/bin/env node
// env-bundle-scan — look for resolved SECRET values (8+ characters; raw, JSON-escaped, base64/base64url or URI-encoded) in any build
// output: a Godot Web export, a Unity WebGL build, a hand-run Vite build. Prints `KEY  relative/file`
// lines, never a value. Every file is read, whatever its extension. Verdict exits: 0 clean, 1 a leak
// or a file or folder it could not read, 2 nothing to scan or nothing to look for,
// 3 when a declared publisher file is missing.
//   node .playdreams/scripts/env-bundle-scan.mjs <build-dir> [--root <project>]
import "./lib/script-run.mjs";
import { existsSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { EnvConfigError, resolveEnv } from "./lib/env-layers.mjs";
import { NO_FILES, releaseSecrets, scanFolder } from "./lib/output-scan.mjs";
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
  const outDir = nodePath.resolve(dir);
  const secrets = releaseSecrets(result);
  const s = scanFolder({ dir: outDir, secrets });
  for (const f of s.findings) out(`${f.key}  ${f.file}`);
  if (!existsSync(outDir) || s.problems.includes(NO_FILES))
    return report(TOOL, unverifiable(`no files under ${dir}`, { unit: UNIT }));
  if (!secrets.needles.length)
    return report(
      TOOL,
      unverifiable(
        [
          "no secret value of 8+ characters is resolved here — nothing to look for",
          ...s.problems,
        ].join("; "),
        { unit: UNIT },
      ),
    );
  const read = { checked: s.scanned, of: s.of, unit: UNIT };
  if (s.status === "fail") {
    const leaks = s.findings.length
      ? [`${s.findings.length} secret value occurrence(s) — key names above`]
      : [];
    const reason = [...leaks, ...s.problems].join("; ");
    return report(TOOL, verdict({ status: "fail", ...read, reason }));
  }
  const detail = `${secrets.needles.length} secret value form(s) sought`;
  return report(TOOL, verdict({ status: "pass", ...read, detail }));
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href)
  process.exit(scanCli(process.argv.slice(2)));
