// Where a command's `cd`s leave it, and the operand helpers that shares with shell-write-targets.mjs.
// Pure, no spawn, no fs.
import { leaf } from "./shell-write-args.mjs";

const words = (s) => new Set(s.trim().split(/\s+/));
const CDS = words("cd pushd push-location set-location sl chdir");
const POPS = words("popd pop-location");
const EVALS = words("eval source . iex invoke-expression invoke-command icm start-process saps");

const isOpt = (v) => v.length > 1 && v.startsWith("-");
export const isAbs = (p) => /^(?:[A-Za-z]:)?[\\/]|^~/.test(p);
export const positional = (w) => w.filter((v) => !isOpt(v));
export const optValue = (w, names) => {
  const i = w.findIndex((v) => names.includes(v.toLowerCase()));
  return i >= 0 ? w[i + 1] : undefined;
};

/** Track the effective directory through a cd-like segment: "" = the start, null = lost. */
export function changeDir(w, state, acc) {
  const name = leaf(w[0] ?? "");
  if (EVALS.has(name) || w.slice(1).some((v) => CDS.has(leaf(v)) || POPS.has(leaf(v)))) {
    state.changed = true; // `eval "cd x"`, `xargs cd`: where it lands is unknowable
    state.dir = null;
    if (EVALS.has(name)) acc.uncertain = true;
  }
  if (POPS.has(name)) {
    state.changed = true;
    state.dir = null;
    return true;
  }
  if (!CDS.has(name)) return false;
  state.changed = true;
  const ops = w.slice(1);
  const arg = optValue(ops, ["-path", "-literalpath"]) ?? positional(ops)[0];
  if (!arg || arg === "-" || /[$%`*?]/.test(arg)) state.dir = null;
  else if (isAbs(arg)) state.dir = arg.replaceAll("\\", "/");
  else if (state.dir !== null) state.dir = state.dir ? `${state.dir}/${arg}` : arg;
  return true;
}
