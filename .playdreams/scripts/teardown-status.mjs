#!/usr/bin/env node
// teardown-status — the reference-teardown preflight the skill runs first.
//
//   node .playdreams/scripts/teardown-status.mjs [--json]
//
// Reports: whether the workflow is enabled (OFF by default — prints the one-line how-to-enable),
// the registered teardown manifests and whether each carries the user's research-only
// confirmation, the last leak scan, and the OPTIONAL Python toolchain (python 3.10+, UnityPy) the
// data track's extraction kit uses. Python is detected, never required: the skill reports what is
// missing and stops the data track; nothing else in the harness depends on it.
//
// Exit (verdict.mjs): 0 enabled, 1 disabled (the skill must stop and relay the hint).

import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import {
  ENABLE_HINT,
  listManifests,
  readLeakState,
  researchOnlyProblem,
  teardownEnabled,
} from "./teardown-config.mjs";
import { report, verdict } from "./verdict.mjs";

const PY_CANDIDATES = [
  ["python3", []],
  ["python", []],
  ["py", ["-3"]],
];

/** The first Python 3.10+ on PATH and its UnityPy version (null when absent). */
export function detectPython({ exec = spawnSync } = {}) {
  const opts = { encoding: "utf8", windowsHide: true, timeout: 15000 };
  for (const [bin, pre] of PY_CANDIDATES) {
    const v = exec(bin, [...pre, "-c", "import sys;print('%d.%d' % sys.version_info[:2])"], opts);
    if (v.error || v.status !== 0) continue;
    const version = String(v.stdout).trim();
    const [maj, min] = version.split(".").map(Number);
    if (maj < 3 || (maj === 3 && min < 10)) continue;
    const u = exec(bin, [...pre, "-c", "import UnityPy;print(UnityPy.__version__)"], opts);
    const unitypy = !u.error && u.status === 0 ? String(u.stdout).trim() : null;
    return { bin: [bin, ...pre].join(" "), version, unitypy };
  }
  return null;
}

// The extraction kit is an optional private add-on: absent, the data track is unavailable and the
// hint says so instead of pointing at files that are not there.
export const KIT_REL = ".playdreams/agent-extensions/reference-teardown";
export const kitPresent = (root) => existsSync(join(root, KIT_REL, "requirements.txt"));
export const PY_HINT = `optional data-track toolchain missing — install Python 3.10+ and \`pip install -r ${KIT_REL}/requirements.txt\` (UnityPy), in a venv outside the project`;
export const NO_KIT_HINT =
  "the data-track extraction kit is not installed in this harness (it is an optional private add-on); the footage track needs no kit";

export function status(root, { exec } = {}) {
  const manifests = listManifests(root).map((p) => {
    let m = null;
    try {
      m = JSON.parse(readFileSync(p, "utf8"));
    } catch {
      /* unreadable -> reported as unconfirmed */
    }
    return {
      path: p,
      files: m?.files?.length ?? 0,
      confirmation: researchOnlyProblem(m) ?? "confirmed",
    };
  });
  const leaks = readLeakState(root);
  return {
    enabled: teardownEnabled(root),
    manifests,
    openLeaks: Array.isArray(leaks?.open) ? leaks.open.length : 0,
    kit: kitPresent(root),
    python: detectPython(exec ? { exec } : {}),
  };
}

export function main(
  argv = process.argv.slice(2),
  io = console,
  { cwd = process.cwd(), exec } = {},
) {
  const s = status(cwd, { exec });
  if (argv.includes("--json")) io.log(JSON.stringify(s, null, 2));
  else {
    io.log(`[teardown-status] workflow: ${s.enabled ? "ENABLED" : "OFF"}`);
    if (!s.enabled) io.log(`  ${ENABLE_HINT}`);
    for (const m of s.manifests)
      io.log(`  manifest ${m.path} — ${m.files} file(s), ${m.confirmation}`);
    if (s.openLeaks)
      io.error(`  [X] ${s.openLeaks} open leak finding(s) — run teardown-leak-guard.mjs`);
    const py = s.python;
    if (!s.kit) io.log(`  kit: absent — ${NO_KIT_HINT}`);
    else if (!py) io.log(`  python: missing — ${PY_HINT}`);
    else
      io.log(`  python: ${py.bin} ${py.version}; UnityPy: ${py.unitypy ?? `missing — ${PY_HINT}`}`);
  }
  const v = s.enabled
    ? verdict({ status: "pass", checked: 1, of: 1, unit: "workflow switch(es)", detail: "enabled" })
    : verdict({ status: "fail", reason: "reference-teardown is disabled for this project" });
  return report("teardown-status", v, io);
}

if (isEntrypoint(import.meta.url)) process.exit(main());
