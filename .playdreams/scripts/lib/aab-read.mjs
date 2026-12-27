// Reads facts out of a finished AAB: its manifest (bundletool) and who signed it (the JDK's jarsigner
// and keytool). A tool that does not answer gives a `problem`, never an empty result. The counterpart
// for an APK is apk-read.mjs, and both give the same shapes.
import { X509Certificate } from "node:crypto";
import { join } from "node:path";
import { findJarsigner, resolveJdk } from "../android-toolchain.mjs";
import { dumpManifest } from "../bundletool.mjs";
import { manifestNode } from "../manifest-xml.mjs";

const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
const ENGLISH = "-J-Duser.language=en"; // the messages below are matched
// Every file that Java reads as part of a signature.
const SIGNATURE = /^META-INF\/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]*)$/i;

/** The app's manifest: { manifest } or { problem }. */
export async function readAabManifest({ file, env, dump = dumpManifest }) {
  const r = await dump(file, { env });
  const why =
    r.reason ||
    String(r.stderr ?? "")
      .trim()
      .split(/\r?\n/)[0] ||
    `exit ${r.code}`;
  if (!r.ok) return { problem: `bundletool could not read the app's manifest (${why})` };
  const manifest = manifestNode(r.xml);
  return manifest?.attrs?.package
    ? { manifest }
    : { problem: "bundletool gave no readable manifest" };
}

/**
 * Who signed it: { status, reason, signers: [{ dn, sha256 }] }, with verdict.mjs statuses. `names` are
 * the file's entries. It must have one signature, and that must cover every entry.
 */
export function readAabSigners({ file, names, env, run }) {
  const jdk = resolveJdk(env);
  const jarsigner = findJarsigner(jdk)?.path;
  const answer = (status, reason, signers = []) => ({ status, reason, signers });
  if (!jarsigner) return answer("unverifiable", "no Java development kit with jarsigner found");
  const parts = names.filter((n) => SIGNATURE.test(n));
  if (parts.every((n) => /\.SF$/i.test(n))) return answer("fail", "it is not signed");
  // One signature is exactly two files with one name: NAME.SF, and NAME.RSA (or .DSA, .EC).
  const kinds = parts.map((n) => /\.(\w+)$/.exec(n)?.[1].toUpperCase()).sort();
  const stems = new Set(parts.map((n) => n.replace(/\.\w+$/, "")));
  if (parts.length !== 2 || stems.size !== 1 || kinds[1] !== "SF" || kinds[0] === "SF")
    return answer("fail", `it does not have exactly one signature: ${parts.join(", ")}`);
  const check = run(jarsigner, [ENGLISH, "-verify", file]);
  const said = `${check.stdout ?? ""}${check.stderr ?? ""}`;
  if (check.error || check.status === null)
    return answer("unverifiable", `jarsigner did not run (${check.error?.message ?? "stopped"})`);
  if (check.status !== 0 || !/^jar verified\./m.test(said))
    return answer("fail", said.trim().split(/\r?\n/)[0] || `jarsigner ended with ${check.status}`);
  if (/unsigned entries/i.test(said)) return answer("fail", "some of its files are not signed");
  const out = run(join(jdk, "bin", exe("keytool")), [
    ENGLISH,
    "-printcert",
    "-rfc",
    "-jarfile",
    file,
  ]);
  // The signer's own certificate comes first, then those that vouch for it.
  const pem = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(out.stdout ?? "");
  if (out.status !== 0 || !pem) return answer("unverifiable", "keytool did not name the signer");
  const cert = new X509Certificate(pem[0]);
  const sha256 = cert.fingerprint256.replaceAll(":", "").toLowerCase();
  return answer("pass", undefined, [{ dn: cert.subject.split("\n").join(", "), sha256 }]);
}

// In an AAB the resource files are protobuf: an attribute's name, then field 3, its value.
const HTTP_SETTING = Buffer.from("cleartextTrafficPermitted");
const FORBIDS = Buffer.from("\x1a\x05false");

/** As apkHttpFiles: → { files, problem }. `entries` are those of every module, by their full names. */
export function aabHttpFiles({ ref, entries }) {
  const allows = ({ bytes }) => {
    for (let at = bytes.indexOf(HTTP_SETTING); at >= 0; at = bytes.indexOf(HTTP_SETTING, at + 1)) {
      const value = at + HTTP_SETTING.length;
      if (!bytes.subarray(value, value + FORBIDS.length).equals(FORBIDS)) return true;
    }
    return false;
  };
  const xml = entries.filter((e) => /^[^/]+\/res\/.+\.xml$/.test(e.name));
  const files = xml.filter(allows).map((e) => e.name);
  if (ref === undefined) return { files };
  const name = /^@(?:[\w.]+:)?xml\/([\w.]+)$/.exec(ref)?.[1];
  const there = xml.some(
    (e) => name && new RegExp(`^base/res/xml[^/]*/${name}\\.xml$`).test(e.name),
  );
  return { files, ...(there ? {} : { problem: "no such file in the app" }) };
}
