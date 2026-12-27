// One guard's answer. A protected guard must say yes or no: a crash, or anything without a true or
// false `block` (nothing, a promise, a text), refuses the call. An ordinary check that crashes says
// nothing (null) and the checks after it still run.
import { errorDenial } from "../../scripts/lib/guard-limits.mjs";
import { guardErrorReason } from "../hook-io.mjs";

export function clearAnswer(d) {
  if (typeof d?.block !== "boolean") throw new Error("no clear answer");
  return d;
}

/** `check`: { name, protected, run }. */
export function runGuard(check, payload) {
  try {
    const d = check.run(payload);
    return check.protected ? clearAnswer(d) : d;
  } catch (e) {
    if (!check.protected) return null;
    return errorDenial(check.name, e, guardErrorReason(check.name));
  }
}
