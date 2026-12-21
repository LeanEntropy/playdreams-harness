// PreToolUse(PowerShell) advisory — NEVER blocks (insights A16). Windows PowerShell 5.1's
// Set-Content/Add-Content write the ANSI codepage by default, and a file written that way turns
// every em dash and curly quote into mojibake for the next tool that reads it as UTF-8. Out-File is
// listed too: its default differs by edition and profile, so naming the encoding is the only spelling
// that is right everywhere. Per pipeline segment: each writer must carry its own `-Encoding utf8*`.
const WRITER = /\b(Set-Content|Add-Content|Out-File)\b/i;
const UTF8 = /-Encoding(?::|\s+)['"]?utf8(?:NoBOM|BOM)?\b/i;

export function decide(payload) {
  if (payload?.tool_name !== "PowerShell") return null;
  const command = String(payload?.tool_input?.command ?? "");
  const bad = command
    .split(/[;|\r\n]|&&|\|\|/)
    .map((seg) => seg.match(WRITER)?.[1] && !UTF8.test(seg) && seg.match(WRITER)[1])
    .filter(Boolean);
  if (!bad.length) return null;
  return {
    warn: true,
    reason: `[ps-encoding] ${[...new Set(bad)].join(", ")} without -Encoding utf8: PowerShell 5.1 writes the ANSI codepage and corrupts em dashes and quotes. Add -Encoding utf8 (or use the Write tool).`,
  };
}
