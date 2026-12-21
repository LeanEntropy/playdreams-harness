import assert from "node:assert/strict";
import { test } from "node:test";
import { extractSubs, normalizeContinuations, stripHeredocs, tokenize } from "./shell-lex.mjs";

const kinds = (s) => tokenize(s).map((t) => (t.t === "word" ? t.v : `<${t.dir ?? "sep"}>`));

test("tokenize: words, separators and redirect operators", () => {
  assert.deepEqual(kinds("cat a.txt > out.txt"), ["cat", "a.txt", "<out>", "out.txt"]);
  // `&&` is two `&` chars -> two seps; empty segments between them are ignored downstream.
  assert.deepEqual(kinds("a && b | c"), ["a", "<sep>", "<sep>", "b", "<sep>", "c"]);
  assert.deepEqual(kinds("cmd < in"), ["cmd", "<in>", "in"]);
});

test("tokenize: quotes are opaque single words", () => {
  assert.deepEqual(kinds("echo 'a > b'"), ["echo", "a > b"]);
  assert.deepEqual(kinds('cat "my file.txt"'), ["cat", "my file.txt"]);
});

test("tokenize: escaped metacharacter is literal; a backslash path is preserved", () => {
  assert.deepEqual(kinds("echo \\> x"), ["echo", ">", "x"]);
  assert.deepEqual(kinds("cat C:\\keys\\release.jks"), ["cat", "C:\\keys\\release.jks"]);
});

test("tokenize: fd dup vs >&word", () => {
  assert.deepEqual(kinds("run 2>&1"), ["run", "<dup>"]);
  assert.deepEqual(kinds("run >&file"), ["run", "<out>", "file"]);
  assert.deepEqual(kinds("cat <>f"), ["cat", "<readwrite>", "f"]);
});

test("normalizeContinuations joins backslash-newline", () => {
  assert.equal(normalizeContinuations("cat \\\n.env"), "cat .env");
});

test("stripHeredocs removes the body, keeps the introducer, returns the body", () => {
  const { stripped, bodies } = stripHeredocs("cat > f <<EOF\nl1\nl2\nEOF\necho done");
  assert.match(stripped, /cat > f <<EOF/);
  assert.doesNotMatch(stripped, /l1/);
  assert.match(stripped, /echo done/);
  assert.deepEqual(bodies, ["l1\nl2"]);
});

test("stripHeredocs: quoted delimiter and <<- indented terminator", () => {
  assert.deepEqual(stripHeredocs("cat <<'PY'\nx=1\nPY").bodies, ["x=1"]);
  assert.deepEqual(stripHeredocs("cat <<-END\n\tbody\n\tEND").bodies, ["\tbody"]);
});

test("extractSubs pulls backtick and $(...) bodies, blanking the outer text", () => {
  const bt = extractSubs("echo `cat .env`");
  assert.deepEqual(bt.subs, ["cat .env"]);
  assert.doesNotMatch(bt.blanked, /cat \.env/);
  const dollar = extractSubs("echo $(cat a $(cat b))");
  assert.deepEqual(dollar.subs, ["cat a $(cat b)"]); // outermost, balanced
});

test("extractSubs: quotes are opaque (a quoted $(...) is not extracted here)", () => {
  assert.deepEqual(extractSubs('echo "$(cat .env)"').subs, []);
});

test("tokenize bash: a backslash escapes a quote inside double quotes; PowerShell keeps it literal", () => {
  const words = (s, o) =>
    tokenize(s, o)
      .filter((t) => t.t === "word")
      .map((t) => t.v);
  const cmd = 'grep "a\\"b; c" f; ls';
  assert.deepEqual(words(cmd, { strict: true, bash: true }), ["grep", 'a"b; c', "f", "ls"]);
  assert.deepEqual(words('echo "x\\.y" a\\\\b', { bash: true }), ["echo", "x\\.y", "a\\b"]);
  assert.throws(() => tokenize("ls a\\; b", { strict: true }), /Ambiguous/);
  assert.doesNotThrow(() => tokenize("ls a\\; b", { strict: true, bash: true }));
});
