// art_import_version (plan 2026-11-18 §9.4): copy one version of an asset (as art_show lists it:
// pathId or path, sha256 and its rev) and its dependencies from whichever working copy holds it into
// the call's checkout (the MCP `workdir`), with the source's provenance. A checkout-class write:
// invoke resolves `workdir` to meta.target. Differing content at a destination is refused with the
// file list until confirm_overwrite is true; a version that changed since `rev` is 409 CHANGED.
import { importVersion } from "../art-import-version.mjs";
import { selectorProblem } from "../art-version-source.mjs";
import { actorFor } from "./art-actor.mjs";
import { untrusted } from "./untrusted.mjs";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const HEX = { type: "string", pattern: "^[0-9a-f]{64}$" };

export const ART_IMPORT_ACTIONS = [
  {
    name: "art_import_version",
    kind: "domain",
    scope: "write",
    target: "checkout",
    paid: false,
    destructive: false,
    button: false,
    description:
      "Import one version of an asset from any working copy into yours (workdir): the file and its sidecars/sheet metadata, at the same paths or under dest, with its provenance. Take pathId (or path), sha256 and rev from art_show. Differing files are refused with a list until confirm_overwrite is true.",
    schema: {
      type: "object",
      properties: {
        pathId: { type: "string", pattern: "^p-[0-9a-f]{24}$" },
        path: { type: "string", maxLength: 400, description: "project-relative path" },
        sha256: { ...HEX, description: "the version (art_show versions[].sha256)" },
        rev: { ...HEX, description: "the version's rev as inspected (art_show)" },
        dest: { type: "string", maxLength: 400, description: "a folder in your working copy" },
        confirm_overwrite: { type: "boolean", default: false },
      },
      required: ["sha256", "rev"],
      additionalProperties: false,
    },
    validate: (a) => {
      if (a.artId !== undefined || selectorProblem(a))
        throw fail(400, "BAD_ARGS", "pass exactly one of pathId or path");
    },
    handler: ({ confirm_overwrite, ...a }, deps, meta) => {
      if (!meta?.target?.root) throw fail(400, "WORKDIR_REQUIRED", "pass workdir: your checkout");
      const actor = actorFor(meta, { chat: deps.chat, login: deps.login });
      const req = { ...a, confirmOverwrite: confirm_overwrite === true };
      const { copied, unchanged, ...out } = importVersion(meta.target.root, meta.target, req, {
        actor,
      });
      return { ...out, ...untrusted({ copied, unchanged }) };
    },
  },
];
