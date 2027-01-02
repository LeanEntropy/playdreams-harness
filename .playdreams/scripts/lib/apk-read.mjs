// Reads facts out of a finished APK with the Android SDK's own tools: its manifest (aapt2) and who
// signed it (apksigner). A tool that does not answer gives a `problem`, never an empty result.
import { dirname, join } from "node:path";
import { findApksigner, resolveJdk, resolveSdk } from "../android-toolchain.mjs";
import { apksignerVerdict } from "../apksigner-verdict.mjs";

const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
const NAMESPACE = "http://schemas.android.com/apk/res/android:";

/** The Android build tools these readers use, or a problem: { aapt2, java, apksigner, problem }. */
export function apkTools(env) {
  const signer = findApksigner(resolveSdk(env));
  const jdk = resolveJdk(env);
  if (!signer || !jdk)
    return { problem: `no ${signer ? "Java development kit" : "Android SDK Build Tools"} found` };
  const dir = dirname(signer.path);
  return {
    aapt2: join(dir, exe("aapt2")),
    java: join(jdk, "bin", exe("java")),
    // The jar itself: apksigner.bat starts whichever Java comes first on PATH.
    apksigner: join(dir, "lib", "apksigner.jar"),
  };
}

/** `aapt2 dump xmltree` text → the node shape of manifest-xml.mjs ({ tag, attrs, children }). */
export function parseXmlTree(text) {
  const root = { tag: "#root", attrs: {}, children: [], depth: -1 };
  const stack = [root];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^(\s*)([EA]): (.*)$/.exec(line);
    if (!m) continue;
    const depth = m[1].length;
    while (stack.at(-1).depth >= depth) stack.pop();
    if (m[2] === "E") {
      const node = { tag: m[3].replace(/ \(line=\d+\)$/, ""), attrs: {}, children: [], depth };
      stack.at(-1).children.push(node);
      stack.push(node);
      continue;
    }
    const a = /^(.+?)(?:\(0x[0-9a-f]+\))?=(?:"(.*)" \(Raw: ".*"\)|(.*))$/.exec(m[3]);
    if (a) stack.at(-1).attrs[a[1].replace(NAMESPACE, "android:")] = a[2] ?? a[3];
  }
  return root;
}

/** The app's manifest: { manifest } or { problem }. */
export function readApkManifest({ file, tools, run }) {
  const out = run(tools.aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", file]);
  const manifest = parseXmlTree(out.stdout).children.find((n) => n.tag === "manifest");
  if (out.status === 0 && manifest?.attrs.package) return { manifest };
  return { problem: `aapt2 could not read the app's manifest (exit ${out.status})` };
}

// A signature can carry a key change: an older key, still accepted on older phones, that `verify` does
// not always name. → why that is or may be so, or null when apksigner says that there is none.
function keyChange({ file, tools, run }) {
  const out = run(tools.java, ["-jar", tools.apksigner, "lineage", "--in", file, "--print-certs"]);
  const said = `${out.stdout ?? ""}${out.stderr ?? ""}`;
  if (/does not contain a valid lineage/i.test(said) && out.status !== 0) return null;
  return out.status === 0
    ? { status: "fail", reason: "it carries a key change, so an older key signed it too" }
    : { status: "unverifiable", reason: "apksigner did not say whether it carries a key change" };
}

/**
 * Who signed it: { status, reason, signers: [{ dn, sha256 }] }, with verdict.mjs statuses. With `only`,
 * a signature that carries a key change is refused as well.
 */
export function readApkSigners({ file, tools, run, only = false }) {
  const args = ["-jar", tools.apksigner, "verify", "--verbose", "--print-certs", file];
  const out = run(tools.java, args);
  const { status, reason } = apksignerVerdict(out);
  const field = (name) =>
    [...String(out.stdout ?? "").matchAll(new RegExp(`certificate ${name}: (.+?)\\r?$`, "gm"))].map(
      (m) => m[1],
    );
  const dns = field("DN");
  const signers = field("SHA-256 digest").map((sha256, i) => ({ dn: dns[i], sha256 }));
  if (status === "pass" && !signers.length)
    return { status: "unverifiable", reason: "apksigner did not name the signer", signers };
  const change = only && status === "pass" ? keyChange({ file, tools, run }) : null;
  return change ? { ...change, signers } : { status, reason, signers };
}

const HTTP_SETTING = "cleartextTrafficPermitted";
const holds = (bytes, text) => bytes.includes(text) || bytes.includes(Buffer.from(text, "utf16le"));

// The files that a reference such as @0x7f110000 stands for, one per kind of phone.
function filesOf(ref, { file, tools, run }) {
  const out = run(tools.aapt2, ["dump", "resources", file]);
  const id = /^@(0x[0-9a-f]+)$/i.exec(ref)?.[1].toLowerCase();
  const block = String(out.stdout ?? "")
    .split(/^\s*resource /m)
    .find((b) => id && b.toLowerCase().startsWith(`${id} `));
  return [...(block ?? "").matchAll(/\(file\) (\S+)/g)].map((m) => m[1]);
}

/**
 * The app's network security files that allow http, or that cannot be read as forbidding it, whichever
 * rule in them it is; and a `problem` when the one the manifest names (`ref`) is not in the app.
 * → { files, problem }
 */
export function apkHttpFiles({ ref, file, entries, tools, run }) {
  const files = entries
    .filter((e) => /^res\/.+\.xml$/.test(e.name) && holds(e.bytes, HTTP_SETTING))
    .map((e) => e.name)
    .filter((name) => {
      const out = run(tools.aapt2, ["dump", "xmltree", "--file", name, file]);
      const set = String(out.stdout ?? "").match(new RegExp(`${HTTP_SETTING}\\S*=.*`, "g")) ?? [];
      return (
        out.status !== 0 || !set.length || !set.every((l) => /=(?:"false"|false)(\s|$)/.test(l))
      );
    });
  if (ref === undefined) return { files };
  const named = filesOf(ref, { file, tools, run });
  const there = named.length > 0 && named.every((n) => entries.some((e) => e.name === n));
  return { files, ...(there ? {} : { problem: "no such file in the app" }) };
}
