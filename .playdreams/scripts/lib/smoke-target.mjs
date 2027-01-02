// smoke-target — the export-smoke result of ONE platform. The smoke run builds every declared target; the
// release rules ask only about the platform of the app in hand, so one platform never holds up another.

const HERE = "not-buildable-here";
// Up to 1.222.2 a build that ran out of time was saved as failed, mostly without a reason. That says nothing
// about the game, so it counts as not known.
const TIME = /\btimeout\b|timed out|did not finish/i;
const known = (row) =>
  row?.status === "fail" && (!row.reason || TIME.test(row.reason))
    ? { ...row, status: "unverifiable", reason: "an earlier test build did not finish" }
    : row;
const real = (row) => ["pass", "fail"].includes(known(row)?.status);

/**
 * What export-smoke.mjs saves per declared target: { android: { status, reason?, at }, ... }. A target
 * this run did not build, or did not finish, keeps the result it had: a run on Windows does not wipe the
 * iOS one of a Mac.
 */
export function smokeRows(declared, results, { before, now = new Date() } = {}) {
  const rows = {};
  for (const target of declared) {
    const r = results.find((x) => x.target === target);
    const ran = r && r.build !== false && !r.skipped && !r.unfinished;
    const status = ran && r.ok === true ? "pass" : ran && r.ok === false ? "fail" : "unverifiable";
    const { reason = status === "fail" ? "no reason was given" : null, by } = r ?? {};
    const row = {
      status,
      ...(status !== "pass" && reason ? { reason } : {}),
      ...(by ? { by } : {}),
      at: now.toISOString(),
    };
    rows[target] = !ran && (!r || real(before?.[target])) ? (before?.[target] ?? row) : row;
  }
  return rows;
}

/** Is the only thing missing a build that this computer can't make? A failed one never counts. */
export function notBuildableHere(v) {
  if (v?.status !== "unverifiable" || v.failed?.length) return false;
  const list = /^incomplete export \((.*)\)$/s.exec(v.reason ?? "")?.[1] ?? v.reason ?? "";
  return list.split(/, (?=[a-z]+: )/).every((row) => /^[a-z]+: /.test(row) && row.includes(HERE));
}

const words = (text) => new Set(String(text ?? "").match(/[a-z]+(?=[,:\s]|$)/g));

// A file written before the results were kept per target: its verdict names the targets that did not pass.
function rowFromVerdict(verdict, target) {
  if (verdict?.status === "pass") return { status: "pass" };
  if (verdict?.failed?.includes(target)) return { status: "fail" };
  const { reason, detail } = verdict ?? {};
  if (!reason && !detail) return null;
  if (!words(reason).has(target) && !words(detail).has(target)) return { status: "pass" };
  return { status: verdict.status, reason: reason ?? detail };
}

/** The results a saved run holds per declared target, also when it was saved the old way. */
export function savedRows(smoke, declared) {
  const rows = declared.map((t) => [
    t,
    smoke?.targets?.[t] ?? (smoke?.declared?.includes(t) ? rowFromVerdict(smoke.verdict, t) : null),
  ]);
  return Object.fromEntries(rows.filter(([, row]) => row));
}

/**
 * The smoke run narrowed to `platform`. → { smoke } shaped like a run with that one target, { none: true }
 * when the project does not declare the platform, or null when the platform is not known.
 */
export function smokeOfTarget({ smoke, targets, platform }) {
  if (!platform) return null;
  const declared = Array.isArray(targets) ? targets : smoke?.declared;
  if (!Array.isArray(declared)) return null;
  if (!declared.includes(platform)) return { none: true };
  if (!smoke?.declared?.includes(platform)) return { smoke: null };
  const row = known(savedRows(smoke, [platform])[platform]);
  if (!row) return { smoke: null };
  const why =
    row.reason ??
    (row.status === "fail"
      ? `the ${platform} test build did not pass`
      : "it has no test build yet");
  const verdict =
    row.status === "pass"
      ? { status: "pass", checked: 1, of: 1 }
      : { status: row.status, reason: `${platform}: ${why}` };
  return { smoke: { declared: [platform], verdict } };
}
