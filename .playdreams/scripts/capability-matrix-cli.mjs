// capability-matrix-cli — the argv driver of capability-matrix.mjs (split out for the line budget;
// capability-matrix.mjs's entry guard calls runCli with the arguments).
//   node capability-matrix.mjs --observations <json> [--out <json>] [--root <dir>] [--force]
//   node capability-matrix.mjs --evaluate [--matrix <json>]
//   node capability-matrix.mjs --dimensions
// Writing needs --observations: a bare call once rebuilt from nothing and overwrote a matrix with an
// all-unknown one. Replacing the matrix a VALIDATED reference intake was stamped against needs
// --force; the ledger consulted is the one of the project that OWNS the output path (the nearest
// ancestor holding a scope-state), so `--root <scratch> --out <project>/…` cannot route around it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  buildMatrix,
  DIMENSIONS,
  evaluateMatrix,
  evaluateMatrixFile,
} from "./capability-matrix.mjs";
import { CAPABILITY_MATRIX, readJsonSafe, SCOPE_STATE } from "./paths.mjs";
// The exit code IS the matrix verdict — 0 pass / 1 fail — from the one contract.
import { EXIT } from "./verdict.mjs";

const USAGE =
  "usage: capability-matrix.mjs --observations <json> [--out <json>] [--root <dir>] [--force]\n" +
  "       capability-matrix.mjs --evaluate [--matrix <json>] | --dimensions";

// The reference-intake status in the ledger of the project owning `path`, or undefined.
export function owningIntakeStatus(path) {
  for (let d = dirname(resolve(path)); ; d = dirname(d)) {
    const ledger = join(d, SCOPE_STATE);
    if (existsSync(ledger)) return readJsonSafe(ledger, null)?.referenceIntake?.status;
    if (dirname(d) === d) return undefined;
  }
}

export function runCli(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = flag("root") ?? ".";
  if (argv.includes("--dimensions")) {
    console.log(JSON.stringify(DIMENSIONS, null, 2));
    process.exit(0);
  }
  if (argv.includes("--evaluate")) {
    const res = evaluateMatrixFile(flag("matrix") ?? join(root, CAPABILITY_MATRIX));
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? EXIT.pass : EXIT.fail);
  }
  const obsPath = flag("observations");
  if (!obsPath) {
    console.error(
      `${USAGE}\n[X] refusing to write: no --observations (an empty build would overwrite the matrix)`,
    );
    process.exit(2);
  }
  if (!existsSync(obsPath)) {
    console.error(`[X] observations file not found: ${obsPath}`);
    process.exit(1);
  }
  try {
    const matrix = buildMatrix(readJsonSafe(obsPath, {}));
    const out = flag("out") ?? join(root, CAPABILITY_MATRIX);
    if (existsSync(out) && owningIntakeStatus(out) === "validated" && !argv.includes("--force")) {
      console.error(
        `[X] refusing to overwrite ${out}: the reference intake was validated against it — re-run with --force to replace it`,
      );
      process.exit(1);
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(matrix, null, 2)}\n`);
    const v = evaluateMatrix(matrix);
    console.log(JSON.stringify({ ...v, out }, null, 2));
    process.exit(v.ok ? EXIT.pass : EXIT.fail);
  } catch (e) {
    console.error(`[X] ${e.message}`);
    process.exit(1);
  }
}
