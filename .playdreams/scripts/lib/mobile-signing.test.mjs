import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { spawnSync } from "./env-child.mjs";
import { put } from "./mobile-build-testkit.mjs";
import { installSigning } from "./mobile-signing.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const project = (gradle = "android {}\n") => {
  const mobile = makeTempDir("signing-");
  const at = (f) => join(mobile, "android/app", f);
  put(at("build.gradle"), gradle);
  return { mobile, at, read: (f) => readFileSync(at(f), "utf8") };
};

test("the rules are added once, after what is there", () => {
  const p = project();
  installSigning(p.mobile);
  const [build, rules] = [p.read("build.gradle"), p.read("playdreams.gradle")];
  assert.equal(build, "android {}\n\napply from: 'playdreams.gradle'\n");
  installSigning(p.mobile);
  assert.deepEqual([p.read("build.gradle"), p.read("playdreams.gradle")], [build, rules]);
  writeFileSync(p.at("playdreams.gradle"), rules.replaceAll("\n", "\r\n"));
  installSigning(p.mobile); // a checkout on Windows
});

test("a line that is commented out is not taken for the real one", () => {
  const p = project("// apply from: 'playdreams.gradle'\n");
  installSigning(p.mobile);
  assert.match(p.read("build.gradle"), /^apply from: 'playdreams\.gradle'$/m);
});

test("a changed copy is used as it is, with a warning; one from an earlier version is renewed", () => {
  const p = project();
  installSigning(p.mobile);
  const rules = p.read("playdreams.gradle");
  const said = [];
  const use = { say: (m) => said.push(m), warn: (m) => said.push(`WARNING ${m}`) };
  writeFileSync(p.at("playdreams.gradle"), "// mine\n");
  installSigning(p.mobile, use);
  assert.match(said.join(), /WARNING .*was changed.*delete the file/);
  assert.equal(p.read("playdreams.gradle"), "// mine\n");

  // The copy of 1.222.0, which deleted a finished app that did not pass.
  const file = ".playdreams/engines/web/release/mobile/playdreams.gradle";
  const git = spawnSync("git", ["show", `2b24bc11:${file}`], {
    cwd: HARNESS_ROOT,
    encoding: "utf8",
  });
  if (git.status !== 0) return; // a shallow clone, or a project without the harness's history
  writeFileSync(p.at("playdreams.gradle"), git.stdout);
  installSigning(p.mobile, use);
  assert.match(said.at(-1), /^\S.*from an earlier harness version/);
  assert.equal(p.read("playdreams.gradle"), rules);
});
