// The tab script a terminal window runs for the dedicated Jen session: titles the window, enters
// the project, runs the wrapper (`node studio-jen-run.mjs <ticket id>`) and keeps the window open
// on a failure so its message can be read. Exit 0 (claude ended) and CLOSED_EXIT (closed by
// studio_jen_close) close it at once. The script carries the ticket id only, never the credential
// (that stays in the 0600 ticket file). Every value is quoted for its shell: PowerShell single
// quotes double an inner quote; POSIX sh single quotes end, escape and reopen.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The wrapper's exit code after a requested close: the tab closes without a pause. */
export const CLOSED_EXIT = 75;

export const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** PowerShell (Windows) script text. */
export function ps1Script({ title, cwd, node, wrapper, ticket }) {
  return [
    "$ErrorActionPreference = 'Continue'",
    `try { $Host.UI.RawUI.WindowTitle = ${psQuote(title)} } catch {}`,
    `Set-Location -LiteralPath ${psQuote(cwd)}`,
    `& ${psQuote(node)} ${psQuote(wrapper)} ${psQuote(ticket)}`,
    "$code = $LASTEXITCODE",
    `if ($code -ne 0 -and $code -ne ${CLOSED_EXIT}) {`,
    '  Write-Host "Jen\'s session ended with exit code $code. Press Enter to close this window."',
    "  [void][Console]::ReadLine()",
    "}",
    "exit $code",
    "",
  ].join("\r\n");
}

/** POSIX sh (macOS, Linux) script text. */
export function shScript({ title, cwd, node, wrapper, ticket }) {
  return [
    "#!/bin/sh",
    `printf '\\033]0;%s\\007' ${shQuote(title)}`,
    `cd ${shQuote(cwd)} || exit 1`,
    `${shQuote(node)} ${shQuote(wrapper)} ${shQuote(ticket)}`,
    "code=$?",
    `if [ "$code" -ne 0 ] && [ "$code" -ne ${CLOSED_EXIT} ]; then`,
    `  printf "Jen's session ended with exit code %s. Press Enter to close this window.\\n" "$code"`,
    "  read _ignored",
    "fi",
    'exit "$code"',
    "",
  ].join("\n");
}

/** Write the script for `platform` into `dir` (0600, 0700 for sh). → its absolute path. */
export function writeTabScript(dir, fields, { platform = process.platform } = {}) {
  mkdirSync(dir, { recursive: true });
  const win = platform === "win32";
  const file = join(dir, `${fields.ticket}.${win ? "ps1" : "sh"}`);
  writeFileSync(file, win ? ps1Script(fields) : shScript(fields), { mode: win ? 0o600 : 0o700 });
  return file;
}
