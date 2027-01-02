import {inputSchema} from "../server/sketchfab-import.mjs";
export const importDraft={
  name:"char_sketchfab_import",kind:"domain",scope:"write",target:"checkout",button:false,
  paid:false,destructive:false,annotations:{readOnlyHint:false,destructiveHint:false},
  description:"Request an owner decision for a Sketchfab model and use. Requires a configured provider. Cannot approve or download.",
  schema:inputSchema
};
export async function requestImport(ctx,args) {
  if (!ctx.sketchfabImports) throw Error("Sketchfab imports disabled");
  return ctx.sketchfabImports.draft(args,()=>ctx.canWrite?.());
}
