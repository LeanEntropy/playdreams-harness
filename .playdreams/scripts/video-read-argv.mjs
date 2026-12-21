// video-read-argv — the flag discipline for every `/read-video` subcommand, in ONE place.
//
// WHY ITS OWN FILE. S3 adds `run`, whose body lives in `video-read-steps.mjs` because it spawns
// child processes and `video-read.mjs` is at the 300-line rule. Two command modules need the same
// parser, and the two alternatives were both worse: a circular import between the CLI and the step
// layer, or a second parser in the step module with its own idea of which flags exist — which is
// precisely how `footage-clips.mjs` came to accept three unknown flags, ignore all three and exit 0
// (`footage-camera.mjs:429-440` records that incident). One table, one parser, one refusal.
import { refuse } from "./video-read-primitives.mjs";

/**
 * What `--help` prints. It lives HERE rather than in `video-read.mjs` for the reason the header
 * gives: this module owns which flags exist, and a synopsis kept anywhere else is a second table
 * free to drift from the one the parser actually enforces. `--help` is the flag a user reaches for
 * first, and until S7 it fell into the unknown-subcommand branch and exited 1.
 */
export const USAGE = `video-read — read a gameplay video into a cited measurement record, then stop.

  video-read.mjs init --video <path> --fps native|<N> --width native|<N> --spans <s:e,…>|whole
       [--clip-id <id>] [--what "<text>"] [--resolution WxH] [--aspect <a>] [--capture-device <d>]
       [--build-type shipped|debug|unknown] [--max-duration <s>] [--max-frames <n>] [--root <dir>]
  video-read.mjs run        --dir <read-dir> [--select <span-ids>] [--force]
  video-read.mjs validate   --dir <read-dir>
  video-read.mjs absence    --dir <read-dir> [--write]
  video-read.mjs handoff    --dir <read-dir> | --verify <handoff-file>
  video-read.mjs check-plan --dir <read-dir> --plan <file>
  video-read.mjs clean      --dir <read-dir> [--work] [--frames] [--all]
  video-read.mjs template   [measurement|span|gap]

--fps, --width and --spans are REQUIRED: they are the measurement basis, and a caller that picks
them silently invents the very thing the four-part citation exists to make traceable.

EXIT 0 pass · 1 fail · 2 unverifiable · 3 absent. A usage, identifier, containment or cap refusal
is a fail: the tool refused, it did not fail to look.`;

/** Per-subcommand value flags. An unlisted `--name` is a REFUSAL, never a silent no-op. */
export const FLAGS = {
  init: new Set(
    "video clip-id fps width spans what resolution aspect capture-device build-type max-duration max-frames root".split(
      " ",
    ),
  ),
  validate: new Set(["dir"]),
  // `--select` is the user-validated span set `spanSetDecision` refuses without (D2c). It is the
  // ONLY way a multi-regime or ambiguous clip reaches `ok: true`, and it is typed by a human on
  // purpose: the refusal exists because a composer that narrowed the spans itself would be choosing
  // the measurement basis the four-part citation exists to make traceable.
  run: new Set(["dir", "select"]),
  clean: new Set(["dir", "root"]),
  // `--write` (a BOOLEAN below) lands the mechanical gap rows; without it the subcommand reports.
  absence: new Set(["dir"]),
  // `--verify <file>` re-hashes the six records against a block already delivered. It carries the
  // FILE rather than a hash, because the file is what a builder was handed and the hash is what the
  // read now says — comparing the two is the whole point, and asking for the hash would ask the
  // caller to supply the answer. `--dir` is optional there: a stored block lives at
  // `<read>/handoffs/<file>`, so the read root is where it already is.
  handoff: new Set(["dir", "verify"]),
  "check-plan": new Set(["dir", "plan"]),
  template: new Set([]),
};

/**
 * Per-subcommand valueless flags — PER-SUBCOMMAND for the same reason `FLAGS` is. A single global
 * set made every boolean legal everywhere, so `handoff --force`, `check-plan --all` and
 * `validate --write` were parsed, stored on the args object nobody reads, and exited 0 having done
 * nothing the caller asked: the `footage-clips.mjs` shape this module's header says it exists to
 * prevent, reached from the other side of the same table.
 *
 * Each set is the booleans that subcommand's BODY actually reads — `run` `--force`
 * (`video-read.mjs` -> `runSteps`), `clean` `--work`/`--frames`/`--all`, `absence` `--write`. The
 * other five subcommands read none, so for them every `--flag` is a value flag or a refusal.
 */
export const BOOLEANS = {
  init: new Set([]),
  validate: new Set([]),
  run: new Set(["force"]),
  clean: new Set(["work", "frames", "all"]),
  absence: new Set(["write"]),
  handoff: new Set([]),
  "check-plan": new Set([]),
  template: new Set([]),
};

export function parseArgv(cmd, argv) {
  const out = { _: [] };
  const booleans = BOOLEANS[cmd] ?? new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const name = a.slice(2);
    if (booleans.has(name)) {
      out[name] = true;
      continue;
    }
    const known = [...FLAGS[cmd], ...booleans].map((f) => `--${f}`).join(" ");
    if (!FLAGS[cmd].has(name)) refuse(`unknown flag --${name} for "${cmd}" — known: ${known}`);
    const v = argv[++i];
    if (v === undefined) refuse(`--${name} needs a value`);
    out[name] = v;
  }
  return out;
}

export const need = (a, f, cmd) => {
  if (!a[f]) refuse(`--${f} is REQUIRED for "${cmd}"`);
  return a[f];
};

/** `--select a,b` -> `["a","b"]`; absent -> `null`, which is NOT the same as "none selected". */
export const listArg = (v) =>
  v === undefined || v === null
    ? null
    : String(v)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
