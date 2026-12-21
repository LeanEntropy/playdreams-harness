// Claude Code `permissions.deny` for the linked publisher file (studio Keys plan G7). The stock
// .claude/settings.json denies Read(./.env) and Read(./.env.local); the publisher file lives outside
// the project, so its absolute path goes into the project's .claude/settings.local.json at set-up,
// where Claude Code itself enforces it. One layer of several: the read hooks are guardrails, not a
// boundary, and neither is this (a script can still open the file). Adds; never removes a rule.
import nodeFs from "node:fs";
import nodePath from "node:path";

/** The Read deny rule for an absolute path (Windows `C:\a\b` -> `Read(//c/a/b)`), or null (UNC). */
export function denyRuleFor(absPath) {
  const s = String(absPath ?? "").replaceAll("\\", "/");
  if (s.startsWith("//")) return null;
  const drive = /^([A-Za-z]):\/(.*)$/.exec(s);
  if (drive) return `Read(//${drive[1].toLowerCase()}/${drive[2]})`;
  return s.startsWith("/") ? `Read(/${s})` : null;
}

/**
 * Add `rule` to <root>/.claude/settings.local.json `permissions.deny`, keeping everything else.
 * -> { ok, changed } | { ok: false, code }. Atomic (temp + rename); never throws.
 */
export function addDenyRule(root, rule, fs = nodeFs) {
  if (!rule) return { ok: false, code: "NO_RULE" };
  const file = nodePath.join(root, ".claude", "settings.local.json");
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e?.code !== "ENOENT") return { ok: false, code: "SETTINGS_UNREADABLE" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return { ok: false, code: "SETTINGS_UNREADABLE" };
  const perms = data.permissions && typeof data.permissions === "object" ? data.permissions : {};
  const deny = Array.isArray(perms.deny) ? perms.deny : [];
  if (deny.includes(rule)) return { ok: true, changed: false };
  data.permissions = { ...perms, deny: [...deny, rule] };
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    return { ok: false, code: "SETTINGS_WRITE_FAILED" };
  }
  return { ok: true, changed: true };
}
