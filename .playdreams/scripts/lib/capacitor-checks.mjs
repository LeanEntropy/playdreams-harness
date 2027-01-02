// The checks behind capacitor-doctor.mjs, one row each: { id, area, status, text, fix }.
//   area "build"    needed for any Android build
//        "release"  needed on top of that for a signed release
//        "studio"   Android Studio, which only opens the project: builds run without it
//   status "pass" | "fail" | "unverifiable". A tool that does not answer is `unverifiable`.
// Each tool is asked itself, at the path the build will use. A version is never guessed from PATH.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  findJarsigner,
  releaseKeystoreCreds,
  resolveJdk,
  resolveReleaseKeystore,
  resolveSdk,
} from "../android-toolchain.mjs";
import { atLeast } from "./capacitor-majors.mjs";

const KEY = "GODOT_ANDROID_KEYSTORE_RELEASE";
const PASSWORD = `${KEY}_PASSWORD`;
// The release scan looks for this password in the finished app, and cannot look for a shorter one.
const MIN_PASSWORD = 8;
const exe = (name) => (process.platform === "win32" ? `${name}.exe` : name);
const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const row = (id, area) => ({
  pass: (text) => ({ id, area, status: "pass", text }),
  fail: (text, fix) => ({ id, area, status: "fail", text, fix }),
  unknown: (text, fix) => ({ id, area, status: "unverifiable", text, fix }),
});

export function checkNode({ node, need }) {
  const r = row("node", "build");
  return atLeast(node, need.node)
    ? r.pass(`Node ${node}`)
    : r.fail(
        `Node ${node} is running, but Node ${need.node} or newer is needed`,
        `run the command with it, for example: fnm exec --using ${need.node} node <command>`,
      );
}

export function checkJava({ env, need, run }) {
  const r = row("java", "build");
  const jdk = resolveJdk(env);
  const get = `install JDK ${need.java}, or Android Studio, which includes one. Point JAVA_HOME at it if it is somewhere unusual`;
  if (!jdk) return r.fail("no Java development kit was found", get);
  const out = run(join(jdk, "bin", exe("java")), ["-version"]);
  const v = /version "(\d+)(?:\.(\d+))?/.exec(`${out.stderr ?? ""}${out.stdout ?? ""}`);
  if (out.status !== 0 || !v) return r.unknown(`Java at ${jdk} did not report its version`, get);
  const major = Number(v[1] === "1" ? v[2] : v[1]); // Java 8 calls itself 1.8
  if (major < need.java) {
    const from = env.JAVA_HOME === jdk ? " (JAVA_HOME points there)" : "";
    return r.fail(`Java ${major} at ${jdk}${from} is too old: Java ${need.java} is needed`, get);
  }
  if (major > need.java)
    return r.unknown(
      `Java ${major} at ${jdk} has not been tested: ${need.java} is known to work`,
      get,
    );
  return r.pass(`Java ${major} at ${jdk}`);
}

export function checkSdk({ env, need }) {
  const [platform, tools] = [row("platform", "build"), row("build-tools", "build")];
  const sdk = resolveSdk(env);
  const get = (part) =>
    `install "${part}" in Android Studio's SDK Manager, or with: sdkmanager "${part}"`;
  if (!sdk) {
    const fix = "install Android Studio, or point ANDROID_SDK_ROOT at an existing SDK";
    return [
      platform.fail("no Android SDK was found", fix),
      tools.fail("no Android SDK was found", fix),
    ];
  }
  const api = need.compileSdk;
  // Google names a platform android-36 or, since minor versions exist, android-37.0.
  const found = [`android-${api}`, `android-${api}.0`].find((n) =>
    existsSync(join(sdk, "platforms", n, "android.jar")),
  );
  const v = need.buildTools;
  const dir = join(sdk, "build-tools", v);
  const revision = /^Pkg\.Revision=(\S+)/m.exec(read(join(dir, "source.properties")) ?? "")?.[1];
  let second;
  if (!existsSync(dir))
    second = tools.fail(
      `SDK Build Tools ${v} are not installed in ${sdk}`,
      get(`build-tools;${v}`),
    );
  else if (!revision)
    second = tools.unknown(`${dir} does not say which version it is`, get(`build-tools;${v}`));
  else if (revision !== v)
    second = tools.fail(`${dir} holds ${revision}, not ${v}`, get(`build-tools;${v}`));
  else second = tools.pass(`SDK Build Tools ${v}`);
  return [
    found
      ? platform.pass(`Android ${api} platform in ${sdk}`)
      : platform.fail(
          `the Android ${api} platform is not installed in ${sdk}`,
          get(`platforms;android-${api}`),
        ),
    second,
  ];
}

export function checkStudio({ need, studioFiles }) {
  const r = row("studio", "studio");
  const file = studioFiles.find((f) => existsSync(f));
  if (!file) return r.fail("not found in its usual place", null);
  let name = "";
  try {
    name = JSON.parse(read(file)).dataDirectoryName ?? "";
  } catch {
    /* reported below */
  }
  const v = /(\d{4}(?:\.\d+)+)$/.exec(name)?.[1];
  if (!v) return r.unknown(`cannot tell its version from ${file}`, null);
  return atLeast(v, need.androidStudio)
    ? r.pass(v)
    : r.fail(`${v} is too old to open the project: ${need.androidStudio} or newer is needed`, null);
}

// The password travels in the environment: a command line is visible to other programs.
function keytool({ env, run, jdk, store, user }, args) {
  const key = ["-keystore", store, "-alias", user, "-storepass:env", PASSWORD];
  return run(join(jdk, "bin", exe("keytool")), ["-J-Duser.language=en", ...args, ...key], {
    env: { ...process.env, ...env },
    keepEnv: [PASSWORD],
  });
}

/**
 * The upload key's certificate as a SHA-256, to compare an app's signature with.
 * → { sha256 } | { none: true } when no upload key is set up | { problem } when it cannot be read.
 */
export function uploadCertificate({ env, run }) {
  const { user, pass } = releaseKeystoreCreds(env);
  if (!env[`${KEY}_PATH`]) return { none: true };
  const store = resolveReleaseKeystore(env);
  const jdk = resolveJdk(env);
  if (!store || !user || !pass || !jdk) return { problem: "the upload key is not set up fully" };
  const out = keytool({ env, run, jdk, store, user }, ["-exportcert", "-rfc"]);
  const pem = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END/.exec(out.stdout ?? "")?.[1];
  if (out.status !== 0 || !pem) return { problem: "the upload key could not be opened" };
  return { sha256: createHash("sha256").update(Buffer.from(pem, "base64")).digest("hex") };
}

/** The upload key: is it configured, and does it open with the password the build will use? */
export function checkReleaseKey({ env, run }) {
  const r = row("release-key", "release");
  const { user, pass } = releaseKeystoreCreds(env);
  const unset = Object.entries({ PATH: env[`${KEY}_PATH`], USER: user, PASSWORD: pass })
    .filter(([, v]) => !v)
    .map(([k]) => `${KEY}_${k}`);
  if (unset.length)
    return r.fail(
      `no upload key is set up: ${unset.join(", ")} missing`,
      "set all three in the project's .env. Keep a backup of the key: an app can only be updated with it",
    );
  const store = resolveReleaseKeystore(env);
  if (!store) return r.fail(`${KEY}_PATH points at a file that does not exist`, null);
  if (pass.length < MIN_PASSWORD)
    return r.unknown(
      `the key's password is under ${MIN_PASSWORD} characters, too short to look for in the finished app`,
      "change it with keytool -storepasswd",
    );
  const jdk = resolveJdk(env);
  if (!jdk) return r.unknown("the key could not be opened without a Java development kit", null);
  if (!findJarsigner(jdk))
    return r.fail(`${jdk} has no jarsigner, which checks the signature`, null);
  const ask = (...args) => keytool({ env, run, jdk, store, user }, args);
  const said = (out) => `${out.stdout ?? ""}${out.stderr ?? ""}`;
  const list = ask("-list");
  if (list.status !== 0) {
    if (/password was incorrect/i.test(said(list)))
      return r.fail("the key's password is wrong", null);
    if (/does not exist/i.test(said(list)))
      return r.fail(`the key file has no key named "${user}"`, null);
    return r.unknown("keytool could not open the key file", null);
  }
  // -list opens only the file. Asking for a certificate request also opens the key inside it.
  const use = ask("-certreq", "-keypass:env", PASSWORD);
  if (use.status === 0) return r.pass("the upload key opens");
  return /recover key/i.test(said(use))
    ? r.fail(
        "the key has its own password, but the build uses one password for both",
        "give them the same one with keytool -keypasswd",
      )
    : r.unknown("keytool could not use the key", null);
}
