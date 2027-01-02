const names = {
  concept:"Concept", "source-image":"Source image", "raw-model":"Raw model",
  "rig-check":"Rig check", rig:"Rig", clip:"Animation", cleanup:"Cleanup", export:"Export"
};
const usd = n => n == null ? "Cost unknown" : n.toLocaleString("en-US",{
  style:"currency",currency:"USD",maximumFractionDigits:5
});
function add(parent,tag,text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}
function disclosure(parent,label,text) {
  const box = add(parent,"details");
  add(box,"summary",label);
  add(box,"small",text);
  return box;
}
const visible = file => file.integrity === "verified" && /[.](png|webp)$/.test(file.store);

export async function sourcesPane(root,c,apiFetch,bake) {
  // Each selection owns its own subtree, including any late replies.
  const pane = add(root,"div");
  add(pane,"strong",bake ? "Baked draft · "+bake.revision.slice(0,13) : c.workspaceRev ?? "Reference image");
  add(pane,"h2",c.name);
  const status = add(pane,"small","Checking sources…");
  const params = new URLSearchParams({id:c.id});
  if (c.workspaceRev) params.set("rev",c.workspaceRev);
  let steps;
  try {
    ({steps} = await apiFetch("plugin/characters/lineage?"+params));
    if (!Array.isArray(steps)) throw new Error();
  } catch {
    if (!bake) {
      status.textContent = "Sources unavailable. Reload to retry.";
      return;
    }
    steps = [];
  }
  if (!pane.isConnected) return;
  if (!steps.length && !bake) {
    status.textContent = "No steps recorded for this character yet.";
    return;
  }
  const tasks = new Map(steps.flatMap(s=>s.tasks.map(t=>[t.provider.task,t.cost.usdEst])));
  status.textContent = (steps.length+Number(!!bake))+" steps"+(tasks.size ?
    " · "+usd([...tasks.values()].reduce((a,b)=>a+b,0))+" estimated for Tripo tasks" : "");
  const chain = add(pane,"div");
  chain.className = "cs-chain";
  const list = add(chain,"div"), detail = add(chain,"section");
  detail.setAttribute("aria-label","Step details");
  detail.tabIndex = 0;
  const images = new Map();
  async function preview(parent,step,file) {
    const img = add(parent,"img");
    img.alt = "";
    const key = file.sha256;
    if (!images.has(key)) images.set(key,apiFetch("plugin/characters/source-image?"+params+
      "&"+new URLSearchParams({step:step.id,sha:key})));
    try {
      img.src = (await images.get(key)).preview;
      await img.decode();
    } catch { img.replaceWith(document.createTextNode("No preview")); }
  }
  function select(step) {
    for (const button of list.children) button.setAttribute("aria-pressed",button.dataset.step === step.id);
    detail.replaceChildren();
    detail.scrollTop = 0;
    add(detail,"b",names[step.kind]+" · "+step.confidence);
    add(detail,"small",step.at+" · "+step.id);
    if (step.stale) add(detail,"strong","Stale dependency or artifact");
    if (step.notes) add(detail,"p",step.notes);
    if (step.approval) add(detail,"strong","Approval documented · "+step.approval.ref);
    if (step.tasks.length) add(detail,"h3","Tasks · "+step.tasks.length);
    for (const {at,provider,cost} of step.tasks) {
      add(detail,"b",provider.name+" · "+provider.endpoint);
      add(detail,"strong",usd(cost.usdEst)+" est. · "+cost.credits+" credits");
      add(detail,"small",provider.task);
      disclosure(detail,provider.request.animation ?? "Parameters and ledger",
        [at,JSON.stringify(provider.request,null,2),cost.ledgerRef].join("\n"));
    }
    for (const group of ["outputs","inputs"]) {
      add(detail,"h3",group+" · "+step[group].length);
      for (const file of step[group]) {
        if (group === "outputs" && visible(file)) preview(detail,step,file);
        add(detail,"div",file.path.split("/").at(-1));
        add(detail,"small","Hash "+file.integrity+" · Link "+file.confidence);
        disclosure(detail,"SHA-256 · "+file.sha256.slice(0,10)+"…",
          [file.sha256,file.path,file.store,file.artId,file.producer,
           file.from && "From "+file.from+" · "+file.linkConfidence].filter(Boolean).join("\n"));
        for (const gen of file.generations ?? []) {
          disclosure(detail,"Generation · "+gen.confidence+" · "+usd(gen.usdEst)+" est.",
            [gen.artId,gen.at,gen.model,gen.prompt ?? "Prompt unavailable",
             gen.sent && gen.sent !== gen.prompt && "Sent prompt\n"+gen.sent].filter(Boolean).join("\n\n"));
        }
      }
    }
    add(detail,"h3","Record");
    add(detail,"small","Actor unknown");
    if (!step.tasks.length && !step.outputs.some(f=>f.generations?.length))
      add(detail,"small","No cost recorded");
    if (step.tool) disclosure(detail,"Tool · "+step.tool.confidence,step.tool.name+"\n"+step.tool.sha256);
    disclosure(detail,"Evidence",step.evidence.join("\n"));
    if (step.gaps.length) {
      add(detail,"h3","Gaps");
      for (const gap of step.gaps) add(detail,"p",gap).className = "cs-warning";
    }
  }
  for (const [i,step] of steps.entries()) {
    const button = add(list,"button");
    button.dataset.step = step.id;
    const file = step.outputs.find(visible);
    if (file) preview(button,step,file);
    else add(button,"i",String(i+1).padStart(2,"0"));
    const label = add(button,"span");
    add(label,"b",names[step.kind]);
    add(label,"small",step.stale ? "Stale" : step.confidence);
    button.onclick = () => select(step);
  }
  if (!bake) return select(steps[0]);
  const button = add(list,"button");
  add(button,"i",String(steps.length+1).padStart(2,"0"));
  const label = add(button,"span");
  const edit=bake.inputs.edit;
  add(label,"b",edit?"Edit rig":"Bake tint");
  add(label,"small","Local · $0");
  button.onclick = () => {
    for (const item of list.children) item.setAttribute("aria-pressed",item===button);
    detail.replaceChildren();
    detail.scrollTop = 0;
    if (edit) disclosure(detail,editSummary(edit),JSON.stringify(edit,null,2));
    else add(detail,"b","Jumper · "+bake.tints.jumper);
    add(detail,"strong","Verified draft · Unpublished");
    add(detail,"small",bake.createdAt);
    add(detail,"h3","Parent · "+bake.parent);
    if (!steps.length) add(detail,"small","Parent history unavailable");
    for (const [name,value] of [["Model",bake.inputs.glb],["Outfit",bake.inputs.outfitRev],
      ["Mask",bake.inputs.mask],["UV",bake.uvHash],["Blender script",bake.inputs.scriptHash]])
      if (value) disclosure(detail,name+" · "+value.replace(/^sha256:/,"").slice(0,10)+"…",value);
    if (bake.spring) {
      add(detail,"h3","Spring revision / "+bake.spring.id.slice(0,13));
      add(detail,"small","Weighted parent / "+bake.spring.parent.slice(0,13));
      disclosure(detail,"Spring settings and lineage",JSON.stringify(bake.spring,null,2));
    }
    add(detail,"h3","Output");
    disclosure(detail,"GLB · "+bake.outputs.glb.slice(7,17)+"…",bake.outputs.glb);
    disclosure(detail,"Revision and job",bake.revision+"\n"+bake.job+"\n"+bake.inputs.script);
  };
  button.click();
  list.scrollTop = list.scrollHeight;
}

export function editSummary(edit) {
  switch (edit.op) {
    case "retarget": return edit.clip+" / "+edit.license+" / Head joint #"+edit.node+" / map "+edit.mapSha.slice(0,12);
    case "paint": return "Painted "+edit.bone+" at "+(edit.strength*100).toFixed(1)+"% strength";
    case "smooth": return "Smoothed selected weights";
    case "normalize": return "Normalised selected weights";
    case "add": return "Added "+edit.name+" under "+edit.parent;
    case "remove": return "Removed "+edit.from;
    case "rest": return "Adjusted rest pose of "+edit.from;
    case "reparent": return "Moved "+edit.from+" under "+edit.parent;
    case "rename": return "Renamed "+edit.from+" to "+edit.to;
    case "chain": return edit.prefix+" / "+edit.count+" bones";
  }
}
