// The publish part of Export. The button is the owner's approval, so a character with Game look
// settings lists every value first, and the click carries the digest of exactly that list.
function add(parent,tag,text) {
  const el = document.createElement(tag);
  if (text!==undefined) el.textContent = text;
  parent.append(el);
  return el;
}

/** What the engine still needs. The studio says it and never edits a prefab or scene. */
function nextStep(result,{id,name}) {
  if (result.importInUnity) return `Unity does not have it yet. In Unity, select ${result.importInUnity} and choose `+
    "Assets > PlayDreams > Import Character Manifest. Prefabs and scenes that use an earlier model stay as they are.";
  const files = (result.reimportInGodot ?? []).map(file=>file.replace(/\.import$/,""));
  // The update comes first: a Reimport with the earlier script would lose the movements again.
  if (result.updateGodotImporter) return "The PlayDreams import script in your Godot game is an earlier or edited version. "+
    "Earlier versions lose small body movements, so characters can look stiffer than here. Ask Claude to update it and to reimport your characters.";
  if (!files.length) return "";
  const names = files.map(file=>file.split("/")[0]).map(c=>c===id ? name : c);
  return `Godot may still show the earlier ${names.join(" and ")}. In Godot, select ${files.join(" and ")} in the FileSystem dock, open the Import tab and click Reimport.`;
}

/** `bake.plan()` and `bake.publish(planDigest)` are the two calls. `looks`: the project has extensions. */
export function publishPanel(box,{bake,looks,id,name}) {
  const list = add(box,"section"), button = add(box,"button"), note = add(box,"small");
  button.type = "button";
  button.className = "btn";
  button.dataset.action = "char_publish";
  note.setAttribute("role","status");
  let digest;
  const ready = () => {
    button.textContent = "Publish to game";
    button.onclick = publish;
    button.disabled = false;
  };
  async function show() {
    button.disabled = true;
    list.replaceChildren();
    try {
      const {plan,planDigest} = await bake.plan(), lines = plan.includes?.extensions ?? [];
      digest = planDigest;
      if (lines.length) {
        add(list,"h3","Game look settings to publish");
        const ul = add(list,"ul");
        for (const line of lines) add(ul,"li",line);
      }
      ready();
      return true;
    } catch (error) {
      note.textContent = "Cannot publish: "+(error?.message ?? "refused");
      button.textContent = "Check again";
      button.onclick = async()=>{ if (await show()) note.textContent = ""; };
      button.disabled = false;
      return false;
    }
  }
  async function publish() {
    button.disabled = true;
    note.textContent = "Publishing...";
    try {
      const result = await bake.publish(digest), step = nextStep(result,{id,name});
      note.textContent = "Published / manifest "+String(result.manifestHash).slice(0,12);
      if (step) add(box,"p",step).dataset.level = "warning";
    } catch (error) {
      const why = "Not published: "+(error?.message ?? "refused");
      note.textContent = why;
      // Also when the settings came from an extension that is no longer installed.
      if (error?.code!=="PLAN_CHANGED") button.disabled = false;
      else await show();
    }
  }
  ready();
  if (looks) {
    button.disabled = true;
    show();
  }
}
