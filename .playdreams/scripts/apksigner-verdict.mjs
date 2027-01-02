// apksigner verify → a verdict (pass | fail | unverifiable), read from stdout, stderr AND the exit
// status. Extracted from export-android.mjs (I041): the old check regexed stdout alone, so an apksigner
// that printed nothing — a .bat shim whose java was missing, a launcher that never started — read as
// "v2=NO v3=NO", a confident UNSIGNED verdict about an apk nobody had actually inspected. Absent
// evidence is `unverifiable` (verdict.mjs), never a fail and never a pass.

// Pure: did apksigner's verify output report a v2/v3 signature? Either ⇒ the apk is signed.
export function parseSignatureVerify(output) {
  const s = output || "";
  return {
    v2: /v2 scheme \(APK Signature Scheme v2\): true/.test(s),
    v3: /v3 scheme \(APK Signature Scheme v3\): true/.test(s),
  };
}

const firstLine = (s) =>
  String(s)
    .split(/\r?\n/)
    .find((l) => l.trim())
    ?.trim() ?? "";

// Pure over a spawnSync result ({ status, signal, stdout, stderr, error }).
export function apksignerVerdict(r = {}) {
  const stdout = String(r.stdout ?? "");
  const stderr = String(r.stderr ?? "");
  const all = `${stdout}\n${stderr}`;
  const no = { v2: false, v3: false };
  if (r.error)
    return {
      status: "unverifiable",
      ...no,
      reason: `apksigner did not launch: ${r.error.message ?? r.error}`,
    };
  if (r.status === null || r.status === undefined)
    return {
      status: "unverifiable",
      ...no,
      reason: `apksigner ended with no exit status (signal ${r.signal ?? "none"})`,
    };
  if (!all.trim())
    return {
      status: "unverifiable",
      ...no,
      reason: `apksigner printed nothing (exit ${r.status}) — no signature verdict to read`,
    };
  const { v2, v3 } = parseSignatureVerify(all);
  if (r.status !== 0) {
    // apksigner's own rejection says DOES NOT VERIFY; any other non-zero exit is the launcher (or
    // java) failing before apksigner judged anything.
    if (/DOES NOT VERIFY/.test(all))
      return { status: "fail", v2, v3, reason: `apksigner: ${firstLine(all)}` };
    return {
      status: "unverifiable",
      v2,
      v3,
      reason: `apksigner exited ${r.status} without a verdict: ${firstLine(stderr || stdout)}`,
    };
  }
  if (v2 || v3) return { status: "pass", v2, v3, reason: "v2/v3 signature verified" };
  if (/Verified using v\d+ scheme/.test(all))
    return { status: "fail", v2, v3, reason: "verified, but with neither a v2 nor a v3 signature" };
  return {
    status: "unverifiable",
    v2,
    v3,
    reason: "apksigner exited 0 but printed no signature-scheme lines",
  };
}
