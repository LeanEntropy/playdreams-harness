// Write-time export_presets.cfg lint core for pretool-dispatch (extracted to keep the dispatcher
// under the 300-line cap). Pure: payload in, { block: false, warn, reason } out.
import { basename } from "node:path";
import { lintExportPresets } from "../scripts/lint-export-presets.mjs";

// Write-time lint for a Godot export_presets.cfg: a broad addons exclude
// (exclude_filter="addons/*" etc.) strips autoload scripts + .gdextension +
// extension_list.cfg out of the packed PCK/AAB — a silent dead feature on device
// (Wave-2 D3 defect). It is always a WARNING: no finding keeps a platform from being set up or
// built, and one preset must not hold up the others in the same file.
// Detection lives in the unit-tested scripts/lint-export-presets.mjs; this only
// shapes the message. Never throws — the module fails open, and a non-cfg path returns allow
// immediately.
function exportPresetsReason(finding, level) {
  const where = finding.preset ? ` in ${finding.preset}` : "";
  const from = level === "block" ? " from a RELEASE/AAB export" : "";
  const head = `WARN (export-presets): exclude_filter "${finding.excludeFilter}"${where} broadly excludes addons/${from}.`;
  return [
    head,
    "  It strips autoloaded addon scripts, .gdextension descriptors, and .godot/extension_list.cfg out of the packed PCK/AAB.",
    "  On device the autoloads fail to load (Unrecognized UID / No loader found) and GDExtensions never register —",
    "  a SILENT dead feature (e.g. IAP) the editor hides because the files are still on disk.",
    '  Fix: exclude only EDITOR-ONLY addons BY NAME (e.g. "addons/gut,addons/editor_tool"), and KEEP every addon',
    "  that has an autoload target, a .gdextension descriptor, or a runtime-load()ed script.",
  ].join("\n");
}

export function exportPresetsLint(payload) {
  const ti = payload?.tool_input ?? {};
  const fp = String(ti.file_path ?? "").replaceAll("\\", "/");
  if (basename(fp) !== "export_presets.cfg") return { block: false };
  const content = ti.content ?? ti.new_string ?? ""; // Write: content; Edit: new_string
  if (!content) return { block: false };
  const { level, findings } = lintExportPresets(content);
  if (level === "ok" || findings.length === 0) return { block: false };
  return { block: false, warn: true, reason: exportPresetsReason(findings[0], level) };
}
