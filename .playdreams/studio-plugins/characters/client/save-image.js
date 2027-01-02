// The stage as a PNG on this computer. Nothing is uploaded or registered as art.
/** <id>-<revision, or draft-<its start>>-<clip or rest>.png, with plain characters only. */
export function imageName(id,revision,clip,draft) {
  const version = draft ? "draft-"+revision.replace(/^r\d+-/,"").slice(0,8) : revision;
  const plain = clip?.split("|").at(-1).toLowerCase().replace(/[^a-z0-9_]+/g,"-").replace(/^-+|-+$/g,"").slice(0,48);
  return `${id}-${version}-${clip ? plain || "clip" : "rest"}.png`;
}

/** `canvas` is a finished picture. Any preview that can draw one can use this. */
export async function saveImage(canvas,name,keep=10000) {
  const blob = await new Promise(done=>canvas.toBlob(done,"image/png"));
  if (!blob) throw Error("The image could not be saved.");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),keep);
}

/** The button among the stage's tools. `off(true)` while Game look draws: the studio cannot read that
 *  picture. The button stays there for the keyboard and a screen reader, with the reason. */
export function saveButton(tools,onsave) {
  const button = document.createElement("button"), why = document.createElement("small");
  button.type = "button";
  button.textContent = "Save image";
  why.id = "cs-save-why";
  why.textContent = "Only in Studio view";
  tools.append(button,why);
  const off = on=>{
    why.hidden = !on;
    button.setAttribute("aria-disabled",String(on));
    if (on) button.setAttribute("aria-describedby",why.id);
    else button.removeAttribute("aria-describedby");
    button.title = on ? "Choose Studio on the stage to save an image" : "Save what the stage shows as a PNG on this computer";
  };
  button.onclick = ()=>{ if (button.getAttribute("aria-disabled")!=="true") onsave(); };
  off(false);
  return {off};
}
