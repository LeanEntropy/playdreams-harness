// verdict-numbers — parse jen-verdict's repeatable --number "<name>=<value>@measured:<command>" |
// "@eyeballed" specs. Its own module because jen-verdict.mjs is export-pinned (plan U11).

export const NUMBER_LABELS = ["measured", "eyeballed"];
const NUMBER_RE = /^([^=@]+?)\s*=\s*(.+?)\s*@(measured|eyeballed)(?::([\s\S]*))?$/;

/** Parse one --number spec into { name, value, label, command? } or { error }. */
export function parseNumber(spec) {
  const m = typeof spec === "string" ? NUMBER_RE.exec(spec.trim()) : null;
  if (!m)
    return {
      error: `--number ${JSON.stringify(spec)} must be "<name>=<value>@measured:<command>" or "<name>=<value>@eyeballed"`,
    };
  const [, rawName, value, label, cmd] = m;
  const name = rawName.trim();
  const command = cmd?.trim();
  if (label === "measured" && !command)
    return {
      error: `--number ${name}: a measured number names the command that produced it (@measured:<command>)`,
    };
  if (label === "eyeballed" && command)
    return {
      error: `--number ${name}: an eyeballed number has no command — label it measured if a command produced it`,
    };
  return { name, value, label, ...(command ? { command } : {}) };
}
