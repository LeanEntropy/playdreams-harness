// Direct launches stay allowed even when the scanner recognizes them. Only owner actions deny.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BASH, findCodexLaunches, PS } from "./codex-exec-analyze.mjs";
import { decide, reason } from "./codex-exec-guard.mjs";

const run = (tool, command) => decide({ tool_name: tool, tool_input: { command } });
const enc = Buffer.from("codex exec x", "utf16le").toString("base64");
const W = "node .playdreams/scripts/codex-review.mjs";

for (const [tool, command] of [
  ["Bash", "codex exec x"],
  ["Bash", "codex"],
  ["Bash", "codex review"],
  ["Bash", 'codex -m gpt-6.3-astra exec "hi"'],
  ["PowerShell", "& codex.exe exec x"],
]) {
  test(`ALLOW: direct ${tool} launch: ${command}`, () => {
    assert.equal(run(tool, command).block, false);
  });
}

// [command, where] — where: "both" | "bash" | "ps".
const LAUNCHES = [
  ['codex exec "review this"', "both"],
  ['codex e -m gpt-x "hi"', "both"],
  ["codex review", "both"],
  ["codex exec review", "both"],
  ["codex resume --last", "both"],
  ["codex fork abc", "both"],
  ["codex cloud", "both"],
  ["codex", "both"],
  ['codex "fix the bug"', "both"],
  ["codex -m gpt-x", "both"],
  ["codex -c model_reasoning_effort=high exec -", "both"],
  ["codex --enable foo exec x", "both"],
  ["codex -p myprofile exec x", "both"],
  ["codex app-server", "both"],
  ["CODEX exec x", "both"],
  ["C:/Users/u/AppData/Roaming/npm/codex.cmd exec x", "both"],
  ["codex.exe exec x", "both"],
  ["/usr/local/bin/codex exec x", "both"],
  ["./codex.ps1 exec x", "both"],
  ["C:/n/vendor/x86_64-pc-windows-msvc/bin/codex-x86_64-pc-windows-msvc.exe exec x", "both"],
  ["npx codex exec x", "both"],
  ["npx -y @openai/codex exec x", "both"],
  ["npx @openai/codex@0.164.0 exec x", "both"],
  ["npx -p @openai/codex codex exec x", "both"],
  ["npm exec -- codex exec x", "both"],
  ["pnpm dlx @openai/codex exec x", "both"],
  ["yarn dlx @openai/codex exec x", "both"],
  ["bunx @openai/codex exec x", "both"],
  ["node C:/x/node_modules/@openai/codex/bin/codex.js exec x", "both"],
  ["cmd /c codex exec x", "both"],
  ['cmd.exe /s /c "codex exec x"', "both"],
  ['powershell -NoProfile -Command "codex exec x"', "both"],
  ['pwsh -c "codex exec x"', "both"],
  [`powershell.exe -NoProfile -EncodedCommand ${enc}`, "both"],
  ['bash -c "codex exec x"', "both"],
  ["sh -c 'codex exec x'", "both"],
  ['bash -lc "codex exec x"', "both"],
  ["ls; codex exec x", "both"],
  ["ls | codex exec -", "both"],
  ["ls\ncodex exec x", "both"],
  ["cmd //c codex exec x", "bash"],
  ["ls && codex exec x", "bash"],
  ["false || codex exec x", "bash"],
  ["FOO=1 codex exec x", "bash"],
  ["env FOO=1 codex exec x", "bash"],
  ["env -i codex exec x", "bash"],
  ["command codex exec x", "bash"],
  ["nohup codex exec x &", "bash"],
  ["timeout 600 codex exec x", "bash"],
  ["sudo -u bob codex exec x", "bash"],
  ["xargs codex exec < list.txt", "bash"],
  ["echo $(codex exec x)", "bash"],
  ['echo "$(codex exec x)"', "bash"],
  ["echo `codex exec x`", "bash"],
  ["diff <(codex exec x) f", "bash"],
  ["(codex exec x)", "bash"],
  ["{ codex exec x; }", "bash"],
  ["if true; then codex exec x; fi", "bash"],
  ['for f in a; do codex exec "$f"; done', "bash"],
  ["C=codex; $C exec x", "bash"],
  ['"$CODEX_BIN" exec x', "bash"],
  ["$(which codex) exec x", "bash"],
  ['"C:\\Program Files\\codex\\codex.exe" exec x', "bash"],
  ["bash <<'EOF'\ncodex exec x\nEOF", "bash"],
  ['echo "codex exec x" | bash', "bash"],
  ['bash <<< "codex exec x"', "bash"],
  ["cat <<EOF\n$(codex exec x)\nEOF", "bash"],
  ["& codex exec x", "ps"],
  ['& "C:\\Users\\u\\codex.exe" exec x', "ps"],
  ["& 'codex.cmd' exec x", "ps"],
  ["C:\\Users\\u\\npm\\codex.cmd exec x", "ps"],
  ["Start-Process codex -ArgumentList 'exec','x'", "ps"],
  ['Start-Process -FilePath codex.exe -ArgumentList "exec x"', "ps"],
  ["Start-Process codex -ArgumentList @('exec','x') -Wait", "ps"],
  ["saps codex 'exec x'", "ps"],
  ["start codex 'exec'", "ps"],
  ["Start-Process codex", "ps"],
  ["Start-Process codex -ArgumentList $a", "ps"],
  ["Start-Process cmd -ArgumentList '/c codex exec x'", "ps"],
  ['Invoke-Expression "codex exec x"', "ps"],
  ["iex 'codex exec x'", "ps"],
  ['"codex exec x" | iex', "ps"],
  ["$c = 'codex'; & $c exec x", "ps"],
  ["& $env:CODEX_BIN exec x", "ps"],
  ["Set-Alias cx codex; cx exec x", "ps"],
  ['Write-Output "$(codex exec x)"', "ps"],
  ["$r = (codex exec x)", "ps"],
  ["Get-Item . | ForEach-Object { codex exec $_ }", "ps"],
  ["Start-Job { codex exec x }", "ps"],
  ["& (Get-Command codex).Source exec x", "ps"],
  ["$env:FOO='1'; codex exec x", "ps"],
  ['$p = @"\n$(codex exec x)\n"@', "ps"],
  ["Get-Date; if ($true) { codex exec x }", "ps"],
  // Security review 1: split spellings the shell joins back into `codex` must reach the scanner.
  ['c"o"dex exec x', "both"],
  ["c'o'dex exec x", "both"],
  ["co\\dex exec x", "bash"],
  ["co`dex exec x", "ps"],
  ["cmd /c co^dex exec x", "both"],
  // Security review 3: commands that run another command found in their argv (fail-closed).
  ["ionice -c3 codex exec x", "bash"],
  ["chrt -f 10 codex exec x", "bash"],
  ["taskset -c 0 codex exec x", "bash"],
  ["flock /tmp/l codex exec x", "bash"],
  ["flock /tmp/l -c 'codex exec x'", "bash"],
  ["find . -name a -exec codex exec x {} \\;", "bash"],
  ["watch -n 5 codex exec x", "bash"],
  ['watch "codex exec x"', "bash"],
  ["script -q -c 'codex exec x' /dev/null", "bash"],
  ["exec -a myname codex exec x", "bash"],
  ['"env" codex exec x', "bash"],
  ["'nohup' codex exec x", "bash"],
  ['"timeout" 60 codex exec x', "bash"],
  ["su -c 'codex exec x' bob", "bash"],
  ["parallel codex exec ::: a b", "bash"],
  // Second review 3: the argv after a wrapper is analysed as a full command.
  [`watch pwsh -enc ${enc}`, "bash"],
  ['flock /tmp/l bash -c "codex exec x"', "bash"],
  ["taskset -c 0 npx @openai/codex exec x", "bash"],
  ["find . -exec sh -c 'codex exec x' \\;", "bash"],
  ["ionice -c3 cmd /c codex exec x", "bash"],
  // Third review: a speculative-offset "assignment" must not mask a later command.
  ['watch CODEX_BIN=ls x; "$CODEX_BIN" exec y', "bash"],
  ["watch C=ls x; C2=codex; $C2 exec y", "bash"],
  // A child shell's assignments never reach the parent.
  ["C=codex; watch 'C=ls true' x; $C exec y", "bash"],
  ["C=codex; bash -c 'C=ls'; $C exec y", "bash"],
  // ...but iex / eval run in the caller's scope, so their assignments DO carry over.
  [`iex '$C="codex"'; & $C exec y`, "ps"],
  ["iex 'sal x codex'; x exec y", "ps"],
  ["eval 'C=codex'; $C exec y", "bash"],
  ["eval codex exec y", "bash"],
];

const OWNER = [
  `${W} models attest x`,
  `${W} models ceiling 5`,
  "node harness-dev/scripts/compat.mjs sign",
  "node harness-dev/scripts/compat.mjs publish",
  "node harness-dev/scripts/compat.mjs print-key",
  "node harness-dev/scripts/release-sign.mjs sign --root . --key-file k --key-id a",
  "node harness-dev/scripts/release-sign.mjs print-public --key-file k --key-id a",
  `node -e "import('./.playdreams/scripts/lib/compat-sign.mjs')"`,
  `${W} models ceiling high`,
  `${W} models attest gpt-x opus --reason r`,
  // Security review 2: positionals read like modelsMain (flags dropped), no --help exemption.
  `${W} models --x ceiling high`,
  `${W} models --json attest gpt-x opus`,
  `${W} models ceiling --help`,
  `${W} models ceiling -h`,
  `${W} models CEILING high`,
  `timeout 60 ${W} models ceiling high`,
  `bash -c "${W} models ceiling high"`,
  `watch -n 5 ${W} models ceiling high`,
  `find . -maxdepth 0 -exec ${W} models attest m opus \\;`,
];

const ALLOW = [
  ["codex --version", "both"],
  ["codex -V", "both"],
  ["codex --help", "both"],
  ["codex -h", "both"],
  ["codex exec --help", "both"],
  ["codex review -h", "both"],
  ["codex help exec", "both"],
  ["codex debug models", "both"],
  ["codex debug models --bundled", "both"],
  ["codex doctor", "both"],
  ["codex doctor --json", "both"],
  ["codex login status", "both"],
  ["codex features list", "both"],
  ["codex.exe --version", "both"],
  ["npx @openai/codex --version", "both"],
  ['cmd /c "codex --version"', "both"],
  [`${W} plan --target a.md --authoredBy opus --wait`, "both"],
  [`${W} code --base main --allow-bypass --wait`, "both"],
  [`${W} models show`, "both"],
  [`${W} models accept reviewer-strong gpt-x`, "both"],
  [`${W} --poll --run plan-1`, "both"],
  // Security review 3: mentions by ordinary readers stay allowed under the fail-closed rule.
  ["grep codex exec file", "both"],
  ['rg "codex exec"', "both"],
  ["cat notes-codex.md", "both"],
  ["git log --grep codex", "both"],
  ["find . -name codex", "bash"],
  ["find . -name codex -exec cat {} \\;", "bash"],
  ["time grep codex exec file", "bash"],
  ["flock /tmp/codex.lock ls", "bash"],
  ['grep -rn "codex exec" .playdreams', "both"],
  ["rg 'codex exec' file.md", "both"],
  ["cat docs/codex.md", "both"],
  ["cat .playdreams/scripts/codex-review.mjs", "both"],
  ['echo "run codex exec later"', "both"],
  ['git commit -m "fix: codex exec guard"', "both"],
  ["echo codex exec | grep codex", "both"],
  ['node x.mjs --focus "codex exec --model y"', "both"],
  ["ls # codex exec x", "both"],
  ["# codex exec x\nls", "both"],
  ["node --test .playdreams/hooks/codex-exec-guard.test.mjs", "both"],
  ["echo '$(codex exec x)'", "bash"],
  ["cat <<'EOF' > notes.md\ncodex exec x\n$(codex exec y)\n`codex exec z`\nEOF", "bash"],
  ["git commit -F - <<'EOF'\ncodex exec x\nEOF", "bash"],
  ["git commit -m \"$(cat <<'EOF'\nfeat: guard `codex exec` (and resume)\nEOF\n)\"", "bash"],
  ["cat <<-EOF\n\tcodex exec x\n\tEOF", "bash"],
  ["Select-String -Pattern 'codex exec' -Path x.md", "ps"],
  ["<# codex exec x #> Get-Date", "ps"],
  ["@'\ncodex exec x\n$(codex exec y)\n'@ | Out-File n.md -Encoding utf8", "ps"],
  ["Write-Output 'codex exec x'", "ps"],
  [`node .playdreams\\scripts\\codex-review.mjs plan --target a.md --wait`, "ps"],
];

const tools = (where) =>
  where === "both" ? ["Bash", "PowerShell"] : where === "bash" ? ["Bash"] : ["PowerShell"];

test("ALLOW: every launch form that can run a model, in each shell tool it parses in", () => {
  for (const [c, w] of LAUNCHES)
    for (const t of tools(w)) {
      const hits = findCodexLaunches(c, t === "Bash" ? BASH : PS);
      assert.ok(hits.length, `scanner missed ${t}: ${c}`);
      assert.equal(run(t, c).block, false, `${t}: ${c}`);
    }
});

test("DENY: owner-authority actions, with the owner text", () => {
  for (const c of OWNER)
    for (const t of ["Bash", "PowerShell"]) {
      const d = run(t, c);
      assert.equal(d.block, true, `${t}: ${c}`);
      assert.match(d.reason, /OWNER-RUN ONLY/);
      assert.match(d.reason, /`!` prefix or in their own terminal/);
    }
});

test("DENY: a direct launch cannot hide a later owner action", () => {
  for (const tool of ["Bash", "PowerShell"]) {
    const d = run(tool, `codex exec x; ${W} models ceiling 5`);
    assert.equal(d.block, true);
    assert.match(d.reason, /models ceiling` is OWNER-RUN ONLY/);
  }
});

test("ALLOW: diagnostics, the wrapper, and text that only mentions codex", () => {
  const blocked = [];
  for (const [c, w] of ALLOW)
    for (const t of tools(w)) if (run(t, c).block) blocked.push(`${t}: ${JSON.stringify(c)}`);
  assert.deepEqual(blocked, []);
});

test("direct launches have no denial reason", () => {
  assert.deepEqual(run("Bash", "codex exec x"), { block: false });
  assert.equal(reason([{ what: "x", owner: false }]), undefined);
});

const chain = `${"watch ".repeat(40)}${"x ".repeat(40)}`;
const longChain = "watch ".repeat(5000) + "x ".repeat(5000);
const manyActions = "find . " + "-exec sh -c 'codex exec x' \\; ".repeat(1000);
const manyCommands = "true; ".repeat(4100);
const manyFiles = `parallel wc -l ::: ${"file ".repeat(4100)};`;
const sign = "node harness-dev/scripts/compat.mjs sign";
for (const [name, command] of [
  ["find -exec after Codex", `find . -exec codex exec x \\; -exec ${sign} \\;`],
  ["sign past the word budget", `${manyActions}-exec ${sign} \\;`],
  ["attestation past the word budget", `${manyActions}-exec ${W} models --json ATTEST x \\;`],
  [
    "owner module on stdin past the word budget",
    `${manyActions}-exec node - \\; <<'EOF'\nimport('./codex-models.mjs')\nEOF`,
  ],
  ["parallel after Codex", `parallel ::: 'codex exec x' '${sign}'`],
  ["nested sign", `${chain}${sign}`],
  ["sign after a 40 KB chain", `${longChain}${sign}`],
  ["nested ceiling", `${chain}${W} models ceiling 5`],
  [
    "pathological chain ending in an owner module",
    `${chain}node -p "import('./.playdreams/scripts/lib/codex-models.mjs')"`,
  ],
  ["attestation after many commands", `${manyCommands}${W} models --json ATTEST x`],
  [
    "owner module on stdin after many commands",
    `${manyCommands}node - <<'EOF'\nimport('./codex-models.mjs')\nEOF`,
  ],
]) {
  test(`DENY: bounded wrapper analysis catches ${name}`, () => {
    const t = performance.now();
    const r = run("Bash", command);
    assert.equal(r.block, true);
    assert.ok(performance.now() - t < 2000, "bounded");
    assert.match(r.reason, /OWNER-RUN ONLY/);
    assert.match(r.reason, /Ask the user.*`!` prefix or in their own terminal/);
  });
}

for (const [name, command, limit] of [
  ["40 KB watch chain", `${longChain}codex`, 2000],
  ["1000 find actions", manyActions, 1000],
]) {
  test(`ALLOW: bounded work for ${name}`, () => {
    const start = performance.now();
    assert.equal(run("Bash", command).block, false);
    const ms = performance.now() - start;
    assert.ok(ms < limit, `took ${ms.toFixed()} ms, expected under ${limit} ms`);
  });
}

for (const [name, command] of [
  ["prompt after many commands", `${manyCommands}codex exec "check the compat shim"`],
  [
    "prompt beyond the depth limit",
    'flock l watch ionice chrt taskset script unbuffer caffeinate codex exec "audit the compat sign flow"',
  ],
  ["echo after parallel", `${manyFiles} echo "compat layer ok"`],
  ["read-only CLI after parallel", `${manyFiles} node harness-dev/scripts/compat.mjs show`],
]) {
  test(`ALLOW: compat mention in ${name}`, () => {
    assert.equal(run("Bash", command).block, false);
  });
}

test("wrapper analysis is bounded: a pathological chain without owner actions stays allowed", () => {
  const t = performance.now();
  const r = run("Bash", `${chain}codex`);
  assert.equal(r.block, false);
  assert.ok(performance.now() - t < 2000, "bounded");
  assert.equal(run("Bash", `${chain}${W} models show`).block, false);
  assert.equal(run("Bash", `watch ${"a ".repeat(200)}ls # codex`).block, false);
});

test("only Bash and PowerShell payloads are judged, and a payload without codex is skipped", () => {
  assert.equal(
    decide({ tool_name: "Write", tool_input: { command: "codex exec x" } }).block,
    false,
  );
  assert.equal(decide({ tool_name: "Bash", tool_input: {} }).block, false);
  assert.equal(decide(null).block, false);
  assert.equal(run("Bash", "ls -la && git status").block, false);
});

test("the pretool dispatcher routes the guard for Bash and PowerShell", async () => {
  const { dispatch } = await import("./pretool-dispatch.mjs");
  for (const t of ["Bash", "PowerShell"]) {
    const direct = dispatch({ tool_name: t, tool_input: { command: "codex exec x" } });
    assert.equal(direct.block, false, t);
    const r = dispatch({ tool_name: t, tool_input: { command: `${W} models ceiling 5` } });
    assert.equal(r.block, true, t);
    assert.equal(r.gate, "codex-exec-guard");
  }
});

// H1: 2,500 nesting levels once overflowed the parser's stack, and the unprotected crash let the
// owner action on the next line through. Past the scan cap the rest is judged as text.
const deep = (open, close, n = 2500) => `${open.repeat(n)}true${close.repeat(n)}`;
for (const [tool, nest, action] of [
  ["Bash", deep("( ", " )"), "node harness-dev/scripts/release-sign.mjs sign"],
  ["Bash", deep("( ", " )"), "node .playdreams/scripts/update-harness.mjs --allow-unsigned"],
  ["Bash", deep("( ", " )"), `${W} models ceiling 5`],
  ["Bash", `echo ${deep("$(echo ", ")")}`, "node harness-dev/scripts/release-sign.mjs sign"],
  ["PowerShell", deep("& { ", " }"), "node harness-dev/scripts/release-sign.mjs sign"],
]) {
  test(`DENY: an owner action after ${tool} nesting 2500 deep (${action.slice(-22)})`, () => {
    const d = run(tool, `${nest}\n${action}`);
    assert.equal(d.block, true);
    assert.match(d.reason, /OWNER-RUN|Only the user/);
  });
}

test("ALLOW: harmless deep nesting is read as text, not an owner action", () => {
  assert.equal(run("Bash", `${deep("( ", " )")}\ncodex exec x`).block, false);
});
