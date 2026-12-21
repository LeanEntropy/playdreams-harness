// The project's gitleaks config and the one path it must never flag: the committed install-base
// manifest (.playdreams/install-base/manifest.json) maps file paths to sha256 hashes, and a path
// holding "api"/"auth"/"key" beside 64 hex chars is exactly gitleaks' generic-api-key shape.
// The allowlist names THAT FILE only: the stock-byte blobs under install-base/ stay scanned.
//
// gitleaks reads a root .gitleaks.toml on its own (pre-commit frameworks, CI actions, a bare
// `gitleaks git`), so the installer ships the harness config where a project has none and MERGES
// the allowlist into one the project already owns — never replacing a project's rules.
import { BASE_MANIFEST_REL } from "./install-base.mjs";

export const GITLEAKS_REL = ".gitleaks.toml";
// Separator-agnostic and suffix-anchored: `gitleaks git` reports repo-relative forward-slash
// paths, `gitleaks dir` on Windows reports absolute ones.
export const INSTALL_BASE_ALLOW_REGEX = `(^|[\\\\/])${BASE_MANIFEST_REL.split("/")
  .map((s) => s.replaceAll(".", "\\."))
  .join("[\\\\/]")}$`;
export const INSTALL_BASE_ALLOW_ENTRY = `'''${INSTALL_BASE_ALLOW_REGEX}'''`;

export function installBaseAllowlistBlock() {
  return [
    "[[allowlists]]",
    'description = "PlayDreams install-base manifest: file paths mapped to sha256 hashes, not secrets"',
    `paths = [${INSTALL_BASE_ALLOW_ENTRY}]`,
    "",
  ].join("\n");
}

export function hasInstallBaseAllowlist(text) {
  return String(text ?? "").includes(INSTALL_BASE_ALLOW_ENTRY);
}

// The harness Figma flow writes .playdreams/var/figma/*.payload.json holding the Figma `fileKey` (a
// file id, not a credential), which gitleaks' generic-api-key flags. Scoped to ALL of: that rule,
// those files, and a match that is exactly a fileKey pair, so any other key in a payload is caught.
export const FIGMA_PAYLOAD_PATH_ENTRY = String.raw`'''(^|[\\/])\.playdreams[\\/]var[\\/]figma[\\/][^\\/]+\.payload\.json$'''`;
export const FIGMA_FILEKEY_REGEX_ENTRY = String.raw`'''^fileKey"\s*:\s*"[0-9A-Za-z]{10,64}"$'''`;

export function figmaFileKeyAllowlistBlock() {
  return [
    "[[allowlists]]",
    'description = "PlayDreams Figma payloads: the Figma fileKey is a file id, not a secret"',
    'targetRules = ["generic-api-key"]',
    'condition = "AND"',
    `paths = [${FIGMA_PAYLOAD_PATH_ENTRY}]`,
    'regexTarget = "match"',
    `regexes = [${FIGMA_FILEKEY_REGEX_ENTRY}]`,
    "",
  ].join("\n");
}

export function hasFigmaFileKeyAllowlist(text) {
  return String(text ?? "").includes(FIGMA_PAYLOAD_PATH_ENTRY);
}

// A config on the legacy [allowlist] table cannot take an [[allowlists]] block (gitleaks rejects
// mixing) and the Figma entry cannot fold into that global table without widening it: no block.
function withFigmaAllowlist(text) {
  if (hasFigmaFileKeyAllowlist(text) || LEGACY_TABLE.test(text)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const base = text.endsWith("\n") ? text : text + eol;
  return `${base}${eol}${figmaFileKeyAllowlistBlock().split("\n").join(eol)}`;
}
const LEGACY_TABLE = /^\s*\[allowlist\]\s*(#.*)?$/m;

// The project's config with the allowlist merged in. Absent/blank → the harness config verbatim.
// gitleaks refuses a file holding both the deprecated [allowlist] table and [[allowlists]], so a
// config on the legacy table gets the path added to THAT table instead of a new block.
export function gitleaksWithInstallBaseAllowlist(existingText, harnessText) {
  const text = existingText == null ? "" : String(existingText);
  if (!text.trim()) return String(harnessText);
  return withFigmaAllowlist(withInstallBase(text));
}

function withInstallBase(text) {
  if (hasInstallBaseAllowlist(text)) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex((l) => /^\s*\[allowlist\]\s*(#.*)?$/.test(l));
  if (header === -1) {
    const base = text.endsWith("\n") ? text : text + eol;
    return `${base}${eol}${installBaseAllowlistBlock().split("\n").join(eol)}`;
  }
  let end = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l));
  if (end === -1) end = lines.length;
  const pathsAt = lines.findIndex((l, i) => i > header && i < end && /^\s*paths\s*=\s*\[/.test(l));
  if (pathsAt === -1) lines.splice(header + 1, 0, `paths = [${INSTALL_BASE_ALLOW_ENTRY}]`);
  // A function replacer: the entry ends in `$'''`, which a replacement STRING reads as `$'`.
  else
    lines[pathsAt] = lines[pathsAt].replace(
      /^(\s*paths\s*=\s*\[)/,
      (open) => `${open}${INSTALL_BASE_ALLOW_ENTRY}, `,
    );
  return lines.join(eol);
}
