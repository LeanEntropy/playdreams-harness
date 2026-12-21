// Could a Grep `glob` match a secret file name? ripgrep's --glob overrides its ignore rules, so a
// recursive Grep from the project root with `.env*`, `*`, `*.*` or `{.env,x}` reads `.env` even though
// a plain recursive Grep skips it (hidden and git-ignored). Spelling-based like the rest of the
// guard: it tests the glob's last segment, braces expanded, against the .env family plus the
// declared publisher file's basename. A guardrail, not a boundary (block-secret-reads.mjs). Key
// files are matched by path elsewhere; probing pd-key.json here would block every `*.json` Grep.
const PROBE_NAMES = [".env", ".env.local", ".env.production", ".env.publisher"];

function expandBraces(glob, depth = 0) {
  const m = /\{([^{}]*)\}/.exec(glob);
  if (!m || depth > 4) return [glob];
  const head = glob.slice(0, m.index);
  const tail = glob.slice(m.index + m[0].length);
  return m[1].split(",").flatMap((alt) => expandBraces(`${head}${alt}${tail}`, depth + 1));
}

function segmentRegex(seg) {
  let re = "";
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      const end = seg.indexOf("]", i + 1);
      if (end < 0) re += "\\[";
      else {
        re += `[${seg
          .slice(i + 1, end)
          .replace(/^!/, "^")
          .replaceAll("\\", "\\\\")}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

/** True when `glob` (a Grep tool `glob`) can match a secret name or one of `extraNames`. */
export function globMayMatchSecret(glob, extraNames = []) {
  if (typeof glob !== "string" || !glob.trim()) return false;
  const names = [...PROBE_NAMES, ...extraNames.filter(Boolean)];
  for (const alt of expandBraces(glob.trim())) {
    if (alt.startsWith("!")) continue; // an exclusion never adds a file
    const last = alt.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? "";
    if (!last) continue;
    let re;
    try {
      re = segmentRegex(last);
    } catch {
      return true; // a glob this cannot read is not proved harmless
    }
    if (names.some((n) => re.test(n))) return true;
  }
  return false;
}
