import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pendingPath, tmpPathFor } from "../scripts/lib/pd-key-file.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import {
  commandTouchesSecret,
  decide,
  isSecretPath,
  mentionsSecret,
} from "./block-secret-reads.mjs";

const enoent = () => {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};
const noFs = { lstatSync: enoent, realpathSync: { native: enoent } }; // nothing exists

test("isSecretPath: .env family", () => {
  assert.equal(isSecretPath(".env"), true);
  assert.equal(isSecretPath("/proj/.env"), true);
  assert.equal(isSecretPath("C:\\proj\\.env.local"), true);
  assert.equal(isSecretPath(".env.production"), true);
  // templates stay readable
  assert.equal(isSecretPath(".env.example"), false);
  assert.equal(isSecretPath("path/.env.sample"), false);
  assert.equal(isSecretPath(".env.template"), false);
});

test("isSecretPath: keys and credentials", () => {
  assert.equal(isSecretPath("server.pem"), true);
  assert.equal(isSecretPath("a/b/private.key"), true);
  assert.equal(isSecretPath("cert.pfx"), true);
  assert.equal(isSecretPath("id_rsa"), true);
  assert.equal(isSecretPath(".npmrc"), true);
  // normal files are fine
  assert.equal(isSecretPath("CLAUDE.md"), false);
  assert.equal(isSecretPath(".jen/config.json"), false);
  assert.equal(isSecretPath(""), false);
});

test("isSecretPath: mobile-release signing material", () => {
  assert.equal(isSecretPath("AuthKey_ABC123.p8"), true); // Apple App Store Connect
  assert.equal(isSecretPath("release.jks"), true); // Android signing
  assert.equal(isSecretPath("C:\\keys\\upload.keystore"), true);
  assert.equal(isSecretPath("fastlane/service-account.json"), true); // Google Play
  assert.equal(isSecretPath("play-service-account-prod.json"), true);
  assert.equal(isSecretPath("service_account.json"), true);
  // a plain project json is not a credential
  assert.equal(isSecretPath("package.json"), false);
  assert.equal(isSecretPath("account.json"), false);
});

test("commandTouchesSecret: blocks real file reads", () => {
  assert.equal(commandTouchesSecret("cat .env"), true);
  assert.equal(commandTouchesSecret("Get-Content .env.local"), true);
  assert.equal(commandTouchesSecret("type .env.production"), true);
  assert.equal(commandTouchesSecret("cp .env.example .env"), true); // target is secret
  assert.equal(commandTouchesSecret("openssl rsa -in server.key"), true);
  assert.equal(commandTouchesSecret("cat ./.env"), true); // path prefix
  assert.equal(commandTouchesSecret('gc "$p\\.env"'), true); // windows path
  assert.equal(commandTouchesSecret("node -e \"fs.readFileSync('.env')\""), true); // inline read
});

test("commandTouchesSecret: blocks reads of signing material", () => {
  assert.equal(commandTouchesSecret("cat key.p8"), true);
  assert.equal(commandTouchesSecret("cat release.jks"), true);
  assert.equal(commandTouchesSecret("Get-Content upload.keystore"), true);
  assert.equal(commandTouchesSecret("cat service-account-prod.json"), true);
  assert.equal(commandTouchesSecret("cat fastlane/service-account.json"), true);
  assert.equal(commandTouchesSecret("keytool -list -keystore release.jks"), true);
  assert.equal(commandTouchesSecret("base64 AuthKey_ABC.p8"), true);
  assert.equal(commandTouchesSecret("cp release.jks /tmp/x"), true); // copy is exfiltration
});

test("commandTouchesSecret: allows code/property tokens (tightened)", () => {
  assert.equal(commandTouchesSecret("cat .env.example"), false);
  assert.equal(commandTouchesSecret("npm run dev"), false);
  assert.equal(commandTouchesSecret("git status"), false);
  assert.equal(commandTouchesSecret(""), false);
  // property access must NOT trip the hook (these tripped the old version)
  assert.equal(commandTouchesSecret("(Get-Content x | ConvertFrom-Json).env.PSObject"), false);
  assert.equal(commandTouchesSecret("if (v.env) { Object.keys(v.env) }"), false);
  assert.equal(commandTouchesSecret("$obj.env.Keys"), false);
});

// A MENTION is not a READ. These all blocked before the read-verb requirement — one of
// them (a commit message containing ".env") blocked a real `git commit`.
test("commandTouchesSecret: allows mentions with no read verb", () => {
  assert.equal(commandTouchesSecret("grep '.env' somefile"), false);
  assert.equal(commandTouchesSecret('rg "\\.env"'), false);
  assert.equal(commandTouchesSecret("git ls-files | grep .env"), false);
  assert.equal(
    commandTouchesSecret('git commit -m "chore(env): stop tracking .env and release.jks"'),
    false,
  );
  assert.equal(commandTouchesSecret("echo ignore .env >> .gitignore"), false);
  assert.equal(commandTouchesSecret("git status --porcelain .env"), false);
  // ...but a grep whose FILE operand is the secret is a real read
  assert.equal(commandTouchesSecret("grep SUPABASE .env"), true);
  assert.equal(commandTouchesSecret("rg -n key fastlane/service-account.json"), true);
});

// ── FIX A (idx15/29/45/54): operand-scoped read detection kills whole-string false positives ──

// NEGATIVES — these blocked (or would have blocked) under the old whole-string heuristic; each is a
// mention with NO genuine secret read operand, so it must now PASS.
test("commandTouchesSecret: FIX A negatives now pass", () => {
  // idx15 — a secret name inside a grep/regex PATTERN, with a read verb in ANOTHER segment.
  assert.equal(commandTouchesSecret("cat notes.txt && grep '\\.env' src.txt"), false);
  assert.equal(commandTouchesSecret("grep 'API.KEY' src/app.gd"), false);
  // idx45 — `config.KEY` attribute access is not a `.key` FILE read.
  assert.equal(commandTouchesSecret('python3 -c "cfg = config.KEY; print(cfg)"'), false);
  // idx29/54 — an inline scratch script reading a NON-secret file.
  assert.equal(
    commandTouchesSecret("python3 <<'PY'\nimport numpy\ndata = open('frame.png')\nPY"),
    false,
  );
  assert.equal(commandTouchesSecret("node -e \"const x = fs.readFileSync('build.log')\""), false);
  // a memory-file text edit via sed touches no secret
  assert.equal(
    commandTouchesSecret("sed -i 's/foo/bar/' .playdreams/var/memory/2026-09-10.md"),
    false,
  );
});

// POSITIVES — the read paths the loosening must NOT open. Each still BLOCKS.
test("commandTouchesSecret: FIX A positive controls still block", () => {
  assert.equal(commandTouchesSecret("cat .env"), true);
  assert.equal(commandTouchesSecret("cat config/signing.key"), true);
  assert.equal(commandTouchesSecret("cat certs/server.pem"), true);
  assert.equal(commandTouchesSecret("head -5 fastlane/upload.keystore"), true);
  assert.equal(commandTouchesSecret("grep SUPABASE_URL .env"), true);
  assert.equal(commandTouchesSecret("cat foo.txt < .env"), true); // stdin redirect of a secret
  assert.equal(commandTouchesSecret("git show HEAD:.env"), true); // rev:path
  // an inline read call whose LITERAL argument is a secret
  assert.equal(commandTouchesSecret("node -e \"fs.readFileSync('.env')\""), true);
  assert.equal(commandTouchesSecret("python3 <<'PY'\nopen('.env').read()\nPY"), true);
});

// ── FIX A hardening (terra R1): loosening regressions CLOSED — each fires on the bad command and
// passes on its clean counterpart. The old whole-string code blocked all of the bad ones. ──
test("commandTouchesSecret: attached / comma / continuation / <> secret reads block", () => {
  assert.equal(commandTouchesSecret("Get-Content -LiteralPath:.env"), true);
  assert.equal(commandTouchesSecret("Get-Content -LiteralPath:README.md"), false);
  assert.equal(commandTouchesSecret("Get-Content -LiteralPath=.env"), true);
  assert.equal(commandTouchesSecret("dd if=.env of=/dev/null"), true);
  assert.equal(commandTouchesSecret("dd if=input.bin of=/dev/null"), false);
  assert.equal(commandTouchesSecret("Get-Content .env,README.md"), true);
  assert.equal(commandTouchesSecret("Get-Content config/signing.key,README.md"), true);
  assert.equal(commandTouchesSecret("Get-Content a.md,README.md"), false);
  assert.equal(commandTouchesSecret("cat \\\n.env"), true); // line continuation
  assert.equal(commandTouchesSecret("cat \\\nREADME.md"), false);
  assert.equal(commandTouchesSecret("cat <>.env"), true); // <> reads
  assert.equal(commandTouchesSecret("cat <>out.txt"), false);
});

test("commandTouchesSecret: command-substitution secret reads block", () => {
  assert.equal(commandTouchesSecret("echo `cat .env`"), true);
  assert.equal(commandTouchesSecret("echo $(cat config/signing.key)"), true);
  assert.equal(commandTouchesSecret("echo `date`"), false);
  assert.equal(commandTouchesSecret("cat `echo .env`"), true); // unrecursed operand -> fallback
});

test("commandTouchesSecret: broadened inline read-call layer (raw/template/concat/join) blocks", () => {
  assert.equal(commandTouchesSecret("python3 -c \"open(r'.env')\""), true);
  assert.equal(commandTouchesSecret("python3 -c \"open(r'data.bin')\""), false);
  assert.equal(commandTouchesSecret("node -e 'fs.readFileSync(`.env`)'"), true);
  assert.equal(commandTouchesSecret("node -e 'fs.readFileSync(`data.bin`)'"), false);
  assert.equal(commandTouchesSecret("python3 -c \"open('./' + '.env')\""), true);
  assert.equal(commandTouchesSecret("python3 -c \"open('./' + 'data.bin')\""), false);
  assert.equal(commandTouchesSecret("python3 -c \"open(os.path.join('.', '.env'))\""), true);
  assert.equal(commandTouchesSecret("python3 -c \"open(os.path.join('.', 'data.bin'))\""), false);
});

test("commandTouchesSecret: fail-closed fallback for unresolvable constructs", () => {
  assert.equal(commandTouchesSecret('eval "cat .env"'), true);
  assert.equal(commandTouchesSecret('eval "cat readme"'), false);
  assert.equal(commandTouchesSecret('bash -c "$CMD; cat .env"'), true);
  assert.equal(commandTouchesSecret('bash -c "$CMD; echo hi"'), false);
  assert.equal(commandTouchesSecret("cat $HOME/.env"), true); // variable target + secret token
  assert.equal(commandTouchesSecret("cat $HOME/notes.txt"), false);
});

test("commandTouchesSecret: escaped '<' is literal (no false block)", () => {
  assert.equal(commandTouchesSecret("echo \\< .env"), false); // \< is not a redirect
  assert.equal(commandTouchesSecret("echo < .env"), true); // real stdin redirect blocks
});

// ── Round-2 terra: the 4 TRUE regressions (old whole-string code blocked; new must too) ──
test("commandTouchesSecret: a glob whose stem is a secret blocks; .environment does not", () => {
  assert.equal(commandTouchesSecret("cat .env*"), true);
  assert.equal(commandTouchesSecret("cat .env.*"), true);
  assert.equal(commandTouchesSecret("cat .env?"), true);
  assert.equal(commandTouchesSecret("cat release.jks*"), true);
  assert.equal(commandTouchesSecret("cat .env[0-9]"), true);
  assert.equal(commandTouchesSecret("cat .environment"), false); // stem is not a secret path
  assert.equal(commandTouchesSecret("cat .envrc"), true); // direnv's file holds keys (owner, 2026-12-25)
});

test("commandTouchesSecret: mentionsSecret parity — keystore/cert via unresolvable var blocks", () => {
  assert.equal(commandTouchesSecret('F=keys/release.jks; cat "$F"'), true);
  assert.equal(commandTouchesSecret('CERT=certs/private.pem; cat "$CERT"'), true);
  assert.equal(commandTouchesSecret('F=notes.txt; cat "$F"'), false);
});

test("commandTouchesSecret: a shell-interpreter heredoc reading a secret blocks", () => {
  assert.equal(commandTouchesSecret("bash <<EOF\ncat .env\nEOF"), true);
  assert.equal(commandTouchesSecret("sh <<'X'\ncat .env\nX"), true);
  assert.equal(commandTouchesSecret("zsh <<EOF\ncat release.jks\nEOF"), true);
  assert.equal(commandTouchesSecret("bash <<EOF\necho hi\nEOF"), false); // no secret in the body
});

test("decide: blocks Read/Edit/Grep on secret paths", () => {
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: ".env" } }).block, true);
  assert.equal(
    decide({ tool_name: "Edit", tool_input: { file_path: "x/.env.local" } }).block,
    true,
  );
  assert.equal(decide({ tool_name: "Grep", tool_input: { path: ".env" } }).block, true);
  // allowed
  assert.equal(
    decide({ tool_name: "Read", tool_input: { file_path: ".env.example" } }).block,
    false,
  );
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: "CLAUDE.md" } }).block, false);
});

test("decide: blocks Bash/PowerShell touching secrets", () => {
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: "cat .env" } }).block, true);
  assert.equal(
    decide({ tool_name: "PowerShell", tool_input: { command: "gc .env.local" } }).block,
    true,
  );
  assert.equal(
    decide({ tool_name: "Bash", tool_input: { command: "cat release.jks" } }).block,
    true,
  );
  // allowed
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: "ls -la" } }).block, false);
  assert.equal(decide({ tool_name: "Write", tool_input: { file_path: ".env" } }).block, false);
  assert.equal(
    decide({ tool_name: "Bash", tool_input: { command: "git commit -m 'note about .env'" } }).block,
    false,
  );
});

test("multi-segment and look-alike env names are secret; only template names are not", () => {
  for (const n of [
    ".env",
    ".env.local",
    ".env.production.local",
    ".env.local.bak",
    ".env.publisher",
    ".env.publisher.bak",
    ".env.example.local",
    ".ENV.EXAMPLE",
    ".Env.Publisher.Example",
  ])
    assert.equal(isSecretPath(n), true, n);
  for (const n of [
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
    ".env.publisher.example",
  ])
    assert.equal(isSecretPath(n), false, n);
});

function trySymlink(target, path) {
  try {
    symlinkSync(target, path, "file");
    return true;
  } catch (e) {
    if (e.code === "EPERM") return false;
    throw e;
  }
}

test("symlinks resolve to their target before the name is judged", (t) => {
  const dir = makeTempDir("bsr-link-");
  writeFileSync(join(dir, ".env"), "A=fake\n");
  writeFileSync(join(dir, "real.env.example"), "A=\n");
  mkdirSync(join(dir, "tpl"));
  writeFileSync(join(dir, "tpl", ".env.example"), "A=\n");
  if (!trySymlink(join(dir, ".env"), join(dir, "link-as-template")))
    return t.skip("symlinks need Developer Mode on Windows");
  mkdirSync(join(dir, "a"));
  trySymlink(join(dir, ".env"), join(dir, "a", ".env.example"));
  trySymlink(join(dir, ".env"), join(dir, "notes.txt"));
  trySymlink(join(dir, "tpl", ".env.example"), join(dir, "b.env.example"));
  assert.equal(isSecretPath(join(dir, "a", ".env.example")), true, "a template-named link to .env");
  assert.equal(isSecretPath(join(dir, "notes.txt")), true, "an innocuous-named link to .env");
  assert.equal(isSecretPath(join(dir, "b.env.example")), false, "a link to a real template");
  assert.equal(
    decide({ tool_name: "Read", cwd: dir, tool_input: { file_path: join(dir, "notes.txt") } })
      .block,
    true,
  );
  assert.equal(
    commandTouchesSecret("cat notes.txt", { cwd: dir }),
    true,
    "an existing Bash operand is resolved",
  );
});

// The same contract through an injected fs, so it runs where real symlinks cannot be created.
test("symlinks resolve to their target (injected fs)", () => {
  const links = {
    "/p/notes.txt": "/p/.env",
    "/p/b.env.example": "/p/tpl/.env.example",
    "/p/dead": null,
  };
  const fs = {
    lstatSync: (p) => {
      const k = p.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "");
      return { isSymbolicLink: () => k in links };
    },
    realpathSync: {
      native: (p) => {
        const t = links[p.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "")];
        if (!t) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return t;
      },
    },
  };
  assert.equal(isSecretPath("notes.txt", { fs, cwd: "/p" }), true, "innocuous-named link to .env");
  assert.equal(isSecretPath("b.env.example", { fs, cwd: "/p" }), false, "link to a real template");
  assert.equal(isSecretPath("dead", { fs, cwd: "/p" }), true, "a dangling link fails closed");
  assert.equal(
    isSecretPath("plain.txt", { fs, cwd: "/p" }),
    false,
    "a regular file is judged by name",
  );
});

// Win32 path spellings that open .env without being spelled `.env` (sol finding 5). Judged on name
// strings and an injected fs only — nothing here reads a real secret file.
test("Windows spellings: trailing dots/spaces and NTFS alternate data streams are secret", () => {
  for (const p of [
    ".env.",
    ".env ",
    ".env. .",
    "C:\\p\\.env.local..",
    ".env::$DATA",
    ".env:x",
    "C:\\p\\.env.local:s:$DATA",
    "id_rsa.",
    "release.jks ",
  ])
    assert.equal(isSecretPath(p, { fs: noFs }), true, p);
  assert.equal(isSecretPath(".env.example.", { fs: noFs }), false, "a template stays a template");
  assert.equal(isSecretPath("notes.txt:stream", { fs: noFs }), false);
  assert.equal(
    decide({ tool_name: "Read", tool_input: { file_path: "C:\\p\\.env::$DATA" } }).block,
    true,
  );
  assert.equal(commandTouchesSecret("Get-Content .env.", { fs: noFs }), true);
  assert.equal(commandTouchesSecret("type .env:hidden", { fs: noFs }), true);
});

test("8.3 short names: an EXISTING path is canonicalized before its name is judged (injected fs)", () => {
  const longOf = {
    "/p/ENV~1": "/p/.env",
    "/p/ENVLOC~1.LOC": "/p/.env.local",
    "/p/README~1.MD": "/p/README.md",
  };
  const key = (p) => p.replaceAll("\\", "/").replace(/^[A-Za-z]:/, "");
  const fs = {
    lstatSync: (p) => {
      if (!(key(p) in longOf)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return { isSymbolicLink: () => false };
    },
    realpathSync: {
      native: (p) => {
        const t = longOf[key(p)];
        if (!t) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return t;
      },
    },
  };
  assert.equal(isSecretPath("ENV~1", { fs, cwd: "/p" }), true);
  // A drive path is absolute only on Windows; POSIX spells the same file /p/….
  const abs = process.platform === "win32" ? "C:\\p\\ENVLOC~1.LOC" : "/p/ENVLOC~1.LOC";
  assert.equal(isSecretPath(abs, { fs, cwd: "/p" }), true);
  assert.equal(isSecretPath("README~1.MD", { fs, cwd: "/p" }), false);
  assert.equal(commandTouchesSecret("cat ENV~1", { fs, cwd: "/p" }), true);
});

test("commands: template reads pass; secret reads block", () => {
  assert.equal(
    commandTouchesSecret(`node -e "require('fs').readFileSync('.env.publisher.example','utf8')"`),
    false,
  );
  assert.equal(commandTouchesSecret('cat "$ROOT/.env.publisher.example"'), false);
  assert.equal(commandTouchesSecret("cat .env.production.local"), true);
  assert.equal(commandTouchesSecret("cat .env.example.local"), true);
  assert.equal(commandTouchesSecret("cat .env.*"), true);
});

// B19 pin (I020 mention cases): naming .env in prose is not a read; a counting grep of it is.
test("PIN: an echoed .env mention passes; grep -c over .env stays blocked", () => {
  const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
  assert.equal(decide(bash('echo "put GODOT_BIN in .env"')).block, false);
  assert.equal(decide(bash("grep -c X .env")).block, true);
});

test("pd-key.json is a secret path", () => {
  assert.equal(isSecretPath("C:/Users/a/.playdreams/auth/pd-key.json", { fs: noFs }), true);
  assert.equal(isSecretPath("/home/a/.playdreams/auth/pd-key.json.pending", { fs: noFs }), true);
  assert.equal(mentionsSecret("cat ~/.playdreams/auth/pd-key.json"), true);
  assert.equal(commandTouchesSecret("cat ~/.playdreams/auth/pd-key.json"), true);
  assert.equal(isSecretPath(".playdreams/scripts/pd-key.mjs", { fs: noFs }), false);
  assert.equal(mentionsSecret("node .playdreams/scripts/pd-key.mjs status"), false);
});

test("every file the key writer creates is a secret path", () => {
  const p = "/home/a/.playdreams/auth/pd-key.json";
  for (const f of [p, pendingPath(p), tmpPathFor(p), tmpPathFor(pendingPath(p))])
    assert.equal(isSecretPath(f, { fs: noFs }), true, f);
});

test("a glob read that could expand to the key file blocks", () => {
  for (const cmd of [
    "cat pd-key*",
    "cat pd-k?y.json",
    "cat pd*",
    "cat pd-key.j[s]on",
    "cat ~/.playdreams/auth/pd-k?y.json",
    "cat ~/.playdreams/auth/*",
    "cat $HOME/.playdreams/auth/*",
    "cat C:/Users/a/.playdreams/auth/*",
    "cat C:\\Users\\a\\.playdreams\\auth\\*",
    "Get-Content C:\\Users\\a\\.playdreams\\auth\\*",
    "Get-Content ~/.playdreams/auth/*",
    "cat ~/.playdreams/au*/*",
  ])
    assert.equal(commandTouchesSecret(cmd, { fs: noFs }), true, cmd);
});

test("negative controls: no glob on the key file, or no read, passes", () => {
  for (const cmd of [
    "node .playdreams/scripts/pd-key.mjs status",
    "cat .playdreams/scripts/pd-key.mjs",
    "ls .playdreams/scripts/*",
    "cat .playdreams/scripts/*",
    "cat *.json",
    "cat q*",
    'echo "keys live in ~/.playdreams/auth/"',
    "echo pd-key*",
  ])
    assert.equal(commandTouchesSecret(cmd, { fs: noFs }), false, cmd);
});

test("negative control: a file glob in the project .playdreams dir is not the auth dir", () => {
  assert.equal(commandTouchesSecret("cat .playdreams/*.json", { fs: noFs }), false);
  assert.equal(commandTouchesSecret("cat .playdreams/auth-notes/*", { fs: noFs }), false);
});
