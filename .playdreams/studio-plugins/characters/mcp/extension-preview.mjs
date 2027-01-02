import { drawPreview, requestSchema } from "../server/extension-preview.mjs";

// A picture runs the game's own code in its engine, so it needs the caller's edit target like a write.
export const previewAction = {
  name:"char_extension_preview",kind:"domain",scope:"write",target:"checkout",button:false,paid:false,destructive:false,
  annotations:{readOnlyHint:false,destructiveHint:false},
  description:"Draw one still picture of a published character in the game's own engine, with a studio extension's saved or given values. Unity: the open editor draws the extension's prefab. Godot: a write-protected Godot draws its scene. Changes no game file. Returns pngPath and which published model was drawn; model.warning says when the game still uses an older one. Never edits, imports, approves or publishes.",
  // The host's schema subset has no open objects: the values are checked against the fields.
  schema:{...requestSchema,properties:{...requestSchema.properties,
    values:{description:"Unsaved field values to show, as an object. Fields left out keep their saved value."}}}
};

export async function previewTool(ctx,args) {
  if (ctx.canWrite?.()!==true) throw Error("Pictures need this checkout's own link.");
  const {png,...result} = await drawPreview(ctx,args);
  return png ? {...result,...ctx.extensions.preview.save(png)} : result;
}
