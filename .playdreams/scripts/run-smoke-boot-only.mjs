// BOOT-ONLY FALLBACK (I050) for run-smoke.mjs, extracted under the 300-line cap. A project with no
// addons/gut gets a plain headless boot of the declared main scene + an error scan — a real, if
// narrower, runtime gate labelled `status:"boot_only"`, `mode:"boot_only"`, `full:false`.
// Like every Godot runner it runs the shared import warmup first (lib/godot-import.mjs), ONLY when
// importCacheStatus says the cache is stale (as run-capture does): a fresh checkout has no .godot/,
// and Godot cannot resolve class_name scripts until the pass has run. An incomplete pass resolves
// `import_unverifiable` (CLI exit 2) instead of booting a half-imported project.
import { importCacheStatus, warmupIfStale } from "./lib/godot-import.mjs";
import { superviseChild } from "./lib/smoke-child.mjs";
import { defaultWarningAllowlist, warningVerdict } from "./smoke-warnings.mjs";

// A trimmed output line that means "a runtime error happened" (shared with run-smoke's GUT scan).
export const ERROR_RE = /^(SCRIPT ERROR:|ERROR:|USER ERROR:)/;
// Boot-path failures Godot prints WITHOUT an ERROR: prefix (or on a continuation line):
// a missing method/property/signal, or a call through a freed/never-assigned reference.
const BOOT_FAULT_RE =
  /(Nonexistent (?:function|property|signal)|on a null instance|base object of type 'Nil'|Cannot call method .* on a null value|Attempt to call .* on a null instance)/;

// Pure: the runtime-error lines of a BOOT-only run — the ERROR_RE set plus the boot-path faults
// Godot prints without an ERROR: prefix (Nonexistent function, null instance, ...). Deduped by
// line so a message matching both patterns is counted once.
export function scanBootErrors(output) {
  return String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => ERROR_RE.test(l) || BOOT_FAULT_RE.test(l));
}

// Pure: argv for the boot — a plain headless boot of the project's declared main scene, quitting
// after `quitAfter` iterations. No GUT, no test suite: this proves the boot path survives.
export const BOOT_ONLY_QUIT_AFTER = 180;
export function bootOnlyArgs(projectDir, quitAfter = BOOT_ONLY_QUIT_AFTER) {
  return ["--headless", "--path", projectDir, "--quit-after", String(quitAfter)];
}

export const BOOT_ONLY_NOTE =
  "BOOT-ONLY run: no GUT addon in the project, so this was a plain headless boot of the main " +
  "scene with an error scan — NOT a full boot-smoke. It proves the boot path does not fault; it " +
  "proves NO test, NO screen walk and NO state progression. Install addons/gut/ for the full gate.";

// Pure: pass/fail for a boot-only run. Nonzero exit, ANY scanned boot fault, or a warning nobody
// allowlisted fails it — the narrow gate reads warnings on exactly the same terms as the full one.
export function bootOnlyVerdict({ exitCode, output, warningAllowlist = undefined }) {
  const errors = scanBootErrors(output);
  const warnings = warningVerdict({
    output,
    allowlist: warningAllowlist ?? defaultWarningAllowlist(),
  });
  const hardOk = exitCode === 0 && errors.length === 0;
  return {
    status: "boot_only",
    mode: "boot_only",
    full: false, // never mistakable for a full smoke
    gut: "missing",
    ok: hardOk && warnings.ok === true,
    exitCode,
    errorCount: errors.length,
    errors,
    warnings,
    note: hardOk && warnings.ok !== true ? `${warnings.note} | ${BOOT_ONLY_NOTE}` : BOOT_ONLY_NOTE,
  };
}

// Warm a stale import cache (own budget), then launch the plain headless boot and resolve a
// boot-only verdict. `statusFn` is the injectable stale-cache probe.
export async function runBootOnly({
  godotBin,
  projectDir,
  spawnFn,
  timeoutMs,
  gutCmdPath,
  importTimeoutMs,
  statusFn = importCacheStatus,
}) {
  const failed = await warmupIfStale({
    godotBin,
    projectDir,
    spawnFn,
    statusFn,
    timeoutMs: importTimeoutMs,
  });
  if (failed) return failed;
  let child;
  try {
    child = spawnFn(godotBin, bootOnlyArgs(projectDir));
  } catch (e) {
    return { status: "godot_missing", ok: false, stderr: String(e) };
  }
  return superviseChild(child, {
    timeoutMs,
    onTimeout: () => ({ mode: "boot_only", full: false, note: BOOT_ONLY_NOTE }),
    onClose: (code, out) => ({
      output: out,
      ...bootOnlyVerdict({ exitCode: code ?? 1, output: out }),
      gutCmdPath,
    }),
  });
}
