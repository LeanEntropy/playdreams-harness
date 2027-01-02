import assert from "node:assert/strict";
import { test } from "node:test";
import { bashIoTargets, stripHeredocs } from "./bash-io-targets.mjs";

test("redirect write targets: >, >>, and fd forms", () => {
  assert.deepEqual(bashIoTargets("echo hi > out.txt").writeTargets, ["out.txt"]);
  assert.deepEqual(bashIoTargets("echo hi >> out.txt").writeTargets, ["out.txt"]);
  assert.deepEqual(bashIoTargets("cmd 2> err.log").writeTargets, ["err.log"]);
  assert.deepEqual(bashIoTargets("cmd &> both.log").writeTargets, ["both.log"]);
  assert.deepEqual(bashIoTargets("echo x>glued.txt").writeTargets, ["glued.txt"]);
});

test("fd duplication (2>&1) is not a file target", () => {
  assert.deepEqual(bashIoTargets("run 2>&1").writeTargets, []);
  assert.deepEqual(bashIoTargets("run > out.txt 2>&1").writeTargets, ["out.txt"]);
});

test("stdin redirect is a read target; here-string / heredoc delimiter are not", () => {
  assert.deepEqual(bashIoTargets("cmd < in.txt").readTargets, ["in.txt"]);
  assert.deepEqual(bashIoTargets("cmd <<< 'inline data'").readTargets, []);
  assert.deepEqual(bashIoTargets("cat <<EOF\nbody\nEOF").readTargets, []);
});

test("heredoc write: cat > file <<EOF ... EOF", () => {
  const r = bashIoTargets("cat > owned.gd <<EOF\nfunc _ready():\n\tpass\nEOF");
  assert.deepEqual(r.writeTargets, ["owned.gd"]);
  assert.deepEqual(r.readTargets, []);
});

test("heredoc body is not parsed as commands", () => {
  // A body line that LOOKS like a read verb must not become a read target.
  const r = bashIoTargets("python3 <<'PY'\ndata = open('img.png')\ncat /etc/passwd\nPY");
  assert.deepEqual(r.readTargets, []);
  assert.deepEqual(r.writeTargets, []);
});

test("read-verb operands are read targets; options with values are captured", () => {
  assert.deepEqual(bashIoTargets("cat a.txt b.txt").readTargets, ["a.txt", "b.txt"]);
  assert.ok(bashIoTargets("openssl rsa -in server.key").readTargets.includes("server.key"));
  assert.ok(
    bashIoTargets("keytool -list -keystore release.jks").readTargets.includes("release.jks"),
  );
  assert.deepEqual(bashIoTargets("cp src.txt dst.txt").readTargets, ["src.txt", "dst.txt"]);
});

test("grep pattern vs file operand disambiguation", () => {
  assert.deepEqual(bashIoTargets("grep 'API.KEY' src/app.gd").readTargets, ["src/app.gd"]);
  assert.deepEqual(bashIoTargets("grep SECRET .env").readTargets, [".env"]);
  assert.deepEqual(bashIoTargets("rg -n key config.txt").readTargets, ["config.txt"]);
  // pattern-only grep reads no file
  assert.deepEqual(bashIoTargets("git ls-files | grep .env").readTargets, []);
});

test("git read subcommands only; rev:path yields the path", () => {
  assert.ok(bashIoTargets("git show HEAD:.env").readTargets.includes(".env"));
  assert.deepEqual(bashIoTargets("git status --porcelain .env").readTargets, []);
  assert.deepEqual(bashIoTargets("git commit -m 'note .env'").readTargets, []);
  assert.ok(bashIoTargets("git -C /repo show HEAD:secret.key").readTargets.includes("secret.key"));
});

test("segments are independent (no cross-segment correlation)", () => {
  const r = bashIoTargets("cat notes.txt && grep '\\.env' file.txt");
  assert.deepEqual(r.readTargets, ["notes.txt", "file.txt"]); // neither is .env
});

test("non-read commands contribute no read targets", () => {
  assert.deepEqual(bashIoTargets("echo ignore .env >> .gitignore").readTargets, []);
  assert.deepEqual(bashIoTargets("echo ignore .env >> .gitignore").writeTargets, [".gitignore"]);
  assert.deepEqual(bashIoTargets("npm run dev").readTargets, []);
});

test("sudo/command passthrough resolves the real command", () => {
  assert.deepEqual(bashIoTargets("sudo cat /etc/shadow").readTargets, ["/etc/shadow"]);
});

test("quoted operands are single opaque words", () => {
  assert.deepEqual(bashIoTargets("cat 'my file.txt'").readTargets, ["my file.txt"]);
  // an inline -e script is one token, never split into file operands
  assert.deepEqual(bashIoTargets("node -e 'const x = 1 > 0'").writeTargets, []);
});

test("empty / non-string input is safe", () => {
  assert.deepEqual(bashIoTargets(""), { readTargets: [], writeTargets: [] });
  assert.deepEqual(bashIoTargets(undefined), { readTargets: [], writeTargets: [] });
});

// ── Hardening (terra R2): parser gaps that let secret reads / owned writes slip through ──

test("attached-value and comma read operands are resolved", () => {
  assert.ok(bashIoTargets("dd if=.env of=/dev/null").readTargets.includes(".env"));
  assert.ok(bashIoTargets("Get-Content -LiteralPath:.env").readTargets.includes(".env"));
  assert.ok(bashIoTargets("Get-Content -LiteralPath=.env").readTargets.includes(".env"));
  assert.deepEqual(bashIoTargets("dd if=input.bin of=out.bin").readTargets.includes(".env"), false);
  const csv = bashIoTargets("Get-Content .env,README.md").readTargets;
  assert.ok(csv.includes(".env") && csv.includes("README.md"));
});

test("command substitution reads are recursed", () => {
  assert.ok(bashIoTargets("echo `cat .env`").readTargets.includes(".env"));
  assert.ok(
    bashIoTargets("echo $(cat config/signing.key)").readTargets.includes("config/signing.key"),
  );
  assert.deepEqual(bashIoTargets("echo `date`").readTargets, []);
});

test("line continuation is joined before parsing", () => {
  assert.ok(bashIoTargets("cat \\\n.env").readTargets.includes(".env"));
});

test("<> read/write redirect records both", () => {
  const r = bashIoTargets("cat <>.env");
  assert.ok(r.readTargets.includes(".env"));
  assert.ok(r.writeTargets.includes(".env"));
});

test("escaped redirect operators are literal, not redirects", () => {
  assert.deepEqual(bashIoTargets("echo \\< .env").readTargets, []); // \< is literal
  assert.deepEqual(bashIoTargets("echo x \\> scripts/enemy.gd").writeTargets, []); // \> is literal
});

test("Windows backslash paths survive tokenization", () => {
  assert.ok(
    bashIoTargets("cat C:\\keys\\release.jks").readTargets.some((p) => /release\.jks/.test(p)),
  );
});

test("PowerShell write cmdlets expose their target (FIX B)", () => {
  assert.ok(
    bashIoTargets("Set-Content scripts/enemy.gd 'x'").writeTargets.includes("scripts/enemy.gd"),
  );
  assert.ok(
    bashIoTargets("Set-Content -Path scripts/enemy.gd -Value x").writeTargets.includes(
      "scripts/enemy.gd",
    ),
  );
  assert.ok(
    bashIoTargets("'x' | Out-File scenes/ui/menu.tscn").writeTargets.includes(
      "scenes/ui/menu.tscn",
    ),
  );
  assert.ok(
    bashIoTargets("Add-Content -LiteralPath:scripts/enemy.gd x").writeTargets.includes(
      "scripts/enemy.gd",
    ),
  );
});

test("bash >&word is a write target, but the fd dup 2>&1 is not (FIX B)", () => {
  assert.ok(
    bashIoTargets("echo owned >&scripts/enemy.gd").writeTargets.includes("scripts/enemy.gd"),
  );
  assert.deepEqual(bashIoTargets("run >&2").writeTargets, []);
  assert.deepEqual(bashIoTargets("run 2>&1").writeTargets, []);
});

test("stripHeredocs returns bodies and keeps the introducer line", () => {
  const { stripped, bodies } = stripHeredocs("cat > f <<EOF\nline1\nline2\nEOF\necho done");
  assert.match(stripped, /cat > f <<EOF/);
  assert.doesNotMatch(stripped, /line1/);
  assert.match(stripped, /echo done/);
  assert.deepEqual(bodies, ["line1\nline2"]);
});

test("Select-String: files by name or by place, never the pattern", () => {
  const reads = (c) => bashIoTargets(c).readTargets;
  assert.deepEqual(reads("Select-String -Path a.log -Pattern .env"), ["a.log"]);
  assert.deepEqual(reads("Select-String -Pattern .env a.log"), ["a.log"]);
  assert.deepEqual(reads("sls .env a.log"), ["a.log"]);
  assert.deepEqual(reads("Select-String -Quiet -Path:.env KEY"), [".env"]);
  assert.deepEqual(reads("sls -Path a.log, .env -Pattern KEY"), ["a.log", ".env"]);
  assert.deepEqual(reads("sls -Encoding utf8 -Context 2 KEY .env"), [".env"]);
});

test("grep: a pattern given by an option leaves every operand a file", () => {
  const reads = (c) => bashIoTargets(c).readTargets;
  for (const c of ["grep -eKEY .env", "grep -ne KEY .env", "grep --regexp=KEY .env", "rg KEY .env"])
    assert.deepEqual(reads(c), [".env"], c);
  assert.deepEqual(reads("grep -m 1 -A 2 .env a.log"), ["a.log"]);
  assert.deepEqual(reads("findstr /I KEY .env"), [".env"]);
  assert.deepEqual(reads("findstr /C:KEY .env"), [".env"]);
});
