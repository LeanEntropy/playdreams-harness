// Test support: a release with a finished mobile/ project, and stand-ins for Vite, Capacitor and
// Gradle that write what those would write. The real ones run in mobile-debug-real.test.mjs.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { packagesFor } from "./capacitor-majors.mjs";
import { listSite } from "./js-release-manifest.mjs";
import { makeTempDir } from "./test-tmp.mjs";

export const put = (file, body = "x") => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
};

/**
 * A JDK folder of empty stand-in files, for JAVA_HOME, so that a test does not depend on the machine's
 * Java. Nothing in it can run. With `jarsigner: false` it is a JDK that cannot check a signature.
 */
export function standInJdk({ jarsigner = true } = {}) {
  const jdk = makeTempDir("standinjdk-");
  const tools = jarsigner ? ["java", "jarsigner"] : ["java"];
  for (const n of tools) for (const f of [n, `${n}.exe`]) put(join(jdk, "bin", f));
  return jdk;
}

/** A workspace whose release "my-game" has an installed Android project. → { root, home, mobile } */
export function mobileWorkspace({ major = 9, version } = {}) {
  const root = makeTempDir("mobbuild-");
  const home = join(root, "release/my-game");
  const mobile = join(home, "mobile");
  put(join(root, "prototypes/my-game/package.json"), "{}");
  const release = {
    schema: 1,
    source: "prototypes/my-game",
    name: "My Game",
    version: "1.0.0",
    web: { base: "./", pwa: false },
    budgets: { initialJsGzipKB: 1500, totalMB: 50 },
    mobile: { appId: "com.studio.mygame", orientation: "any", versionCodeOffset: 0 },
  };
  put(join(home, "release.json"), JSON.stringify(release));
  const { dependencies, devDependencies } = packagesFor(major);
  const packages = {};
  for (const [name, pin] of Object.entries({ ...dependencies, ...devDependencies })) {
    packages[`node_modules/${name}`] = { version: version ?? pin };
    put(
      join(mobile, "node_modules", name, "package.json"),
      JSON.stringify({ version: version ?? pin }),
    );
  }
  put(join(mobile, "package-lock.json"), JSON.stringify({ packages }));
  put(join(mobile, "capacitor.config.json"), '{"appId":"com.studio.mygame"}');
  put(join(mobile, "android/app/src/main/AndroidManifest.xml"), "<manifest>\n</manifest>\n");
  for (const f of ["gradlew", "gradlew.bat"]) put(join(mobile, "android", f));
  return { root, home, mobile };
}

export const APK = "app/build/outputs/apk/debug/app-debug.apk";

/** Steps that build an "APK" holding the hashes of the game's files. `game` is the page's text. */
export const fakeSteps = (game = "game", log = []) => ({
  log,
  site({ tmp, base }) {
    log.push(`site ${base}`);
    const site = join(tmp, "site");
    put(join(site, "index.html"), `<!doctype html><head></head>${game}`);
    return { site, env: { env: {}, scrub: new Set() }, notes: [] };
  },
  sync({ mobile }) {
    log.push("sync");
    cpSync(join(mobile, "www"), join(mobile, "android/app/src/main/assets/public"), {
      recursive: true,
      force: true,
    });
  },
  gradle({ android, to }) {
    log.push("gradle");
    put(to, JSON.stringify(listSite(join(android, "app/src/main/assets/public"))));
  },
  verify({ file, files }) {
    log.push("verify");
    const same = existsSync(file) && readFileSync(file, "utf8") === JSON.stringify(files);
    return {
      status: same ? "pass" : "fail",
      rows: [{ id: "game-files", status: same ? "pass" : "fail", text: "game" }],
    };
  },
});
