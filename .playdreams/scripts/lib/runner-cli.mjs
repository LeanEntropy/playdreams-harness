// runner-cli — the shared argv guard for the Godot runners (run-smoke, run-capture, run-perf,
// run-fidelity, conformance-run). Every runner used to read argv loosely: `--help` or a typo'd flag
// was taken as a positional (a project dir, a test path) and the runner went on to spawn Godot
// against it. The guard runs FIRST, before env loading and before any spawn:
//   --help / -h      -> usage on stdout, exit 0
//   an unknown flag  -> names the flag on stderr, exit 1
//   --timeout-ms N   -> parsed (positive integer) when the runner opts in with `timeout: true`
//   --import-timeout-ms N -> the import warmup's OWN budget (lib/godot-import.mjs), opt-in `importTimeout: true`
// `spec`: { usage, booleans?, values?, multi?, rest?, suggest?, timeout?, importTimeout?, checks? }.
// `checks` maps a flag name to `(value) => errorString | null`; a present flag that fails its check
// is a bad arg like any other (run-perf's `--scene` must be a res:// .tscn/.scn).
// Flag names are given WITHOUT dashes. `multi` names repeatable flags that each take EXACTLY ONE
// value, taken verbatim even when it looks like a flag (run-capture's `--game-arg --level=3`); every
// occurrence is kept, in order, as an array. `rest` names a flag after which every arg is forwarded
// verbatim and never checked. `suggest(name, raw)` may return a hint for an unknown-flag error.
// `allowEmpty` names multi flags whose value may be the empty string (run-capture's `--user-arg ""`,
// a real argv element). A SCALAR value flag never takes a flag-looking next token as its value
// (`--width --typo` names --width as missing its value); a negative number is not flag-looking.
import { EXIT } from "../verdict.mjs";

const isFlag = (a) => typeof a === "string" && /^-{1,2}[^\d-]/.test(a);

// Pure: parse argv against the spec. Never exits; `error` is set on the first bad arg.
export function parseRunnerArgs(argv, spec = {}) {
  const booleans = new Set(spec.booleans ?? []);
  const values = new Set(spec.values ?? []);
  const multi = new Set(spec.multi ?? []);
  const allowEmpty = new Set(spec.allowEmpty ?? []);
  if (spec.timeout) values.add("timeout-ms");
  if (spec.importTimeout) values.add("import-timeout-ms");
  const out = {
    help: false,
    error: null,
    flags: {},
    positional: [],
    rest: [],
    timeoutMs: null,
    importTimeoutMs: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      out.help = true;
      continue;
    }
    if (!isFlag(a)) {
      out.positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = (eq === -1 ? a : a.slice(0, eq)).replace(/^-{1,2}/, "");
    if (spec.rest && name === spec.rest) {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (multi.has(name)) {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (v === undefined || (v === "" && !allowEmpty.has(name))) {
        out.error = `flag --${name} needs a value`;
        return out;
      }
      out.flags[name] = [...(out.flags[name] ?? []), v];
      continue;
    }
    if (booleans.has(name) && eq === -1) {
      out.flags[name] = true;
      continue;
    }
    if (values.has(name)) {
      const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
      if (v === undefined || v === "") {
        out.error = `flag --${name} needs a value`;
        return out;
      }
      if (eq === -1 && (isFlag(v) || v === "--")) {
        out.error = `flag --${name} needs a value (got the flag ${v})`;
        return out;
      }
      out.flags[name] = v;
      continue;
    }
    const hint = spec.suggest?.(name, a);
    out.error = hint ? `unknown flag: ${a} — ${hint}` : `unknown flag: ${a}`;
    return out;
  }
  for (const [flag, check] of Object.entries(spec.checks ?? {})) {
    if (out.flags[flag] === undefined) continue;
    const err = check(out.flags[flag]);
    if (err) {
      out.error = err;
      return out;
    }
  }
  for (const [flag, key] of [
    ["timeout-ms", "timeoutMs"],
    ["import-timeout-ms", "importTimeoutMs"],
  ]) {
    if (out.flags[flag] === undefined) continue;
    const n = Number(out.flags[flag]);
    if (!Number.isInteger(n) || n <= 0) {
      out.error = `--${flag} must be a positive integer (milliseconds), got ${out.flags[flag]}`;
      return out;
    }
    out[key] = n;
  }
  return out;
}

// Parse and enforce: help exits 0, a bad flag exits 1 — both before the caller can spawn anything.
// `io` is injectable for tests ({ log, error, exit }).
export function guardRunnerCli(argv, spec, io = {}) {
  const log = io.log ?? ((s) => console.log(s));
  const error = io.error ?? ((s) => console.error(s));
  const exit = io.exit ?? ((c) => process.exit(c));
  const parsed = parseRunnerArgs(argv, spec);
  if (parsed.help) {
    log(spec.usage ?? "usage: see the script header");
    exit(EXIT.pass);
    return parsed;
  }
  if (parsed.error) {
    error(`${parsed.error}\n${spec.usage ?? ""}`.trimEnd());
    exit(EXIT.fail);
    return parsed;
  }
  return parsed;
}
