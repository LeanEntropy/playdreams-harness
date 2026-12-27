export function workerFailure(reason) {
  if (reason==="blender_exit") return "Blender exited unexpectedly. No draft was saved.";
  if (reason==="interrupted") return "Job interrupted. No draft was saved.";
}

// Remember one job per character in this tab. The host rechecks ownership on every request.
export function jobPanel(panel,apiFetch,generation,signal,input,review) {
  const {id:char,...pins} = input;
  const key = "characters.job."+generation+"."+char;
  const box = document.createElement("section");
  box.innerHTML = `<strong>Local Blender · $0</strong><small role="status"></small>
    <button type="button" data-action="char_job">Bake saved tint</button><button type="button" data-action="char_job_status" hidden></button>`;
  panel.append(box);
  portraitPanel(panel,apiFetch,generation,signal,input);
  const [start,action] = box.querySelectorAll("button");
  const status = box.querySelector("small");
  const post = (route,body={id},binary=false) =>
    apiFetch("plugin/characters/"+route,{method:"POST",body,generation,binary});
  let id, outfitRev, locked = false, editing = false, timer;
  try { id = sessionStorage.getItem(key); } catch {}
  signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  function update(value,dirty) {
    editing = dirty;
    action.disabled = editing && !locked;
    outfitRev = value;
    start.disabled = locked || !value;
    if (!id && !locked) status.textContent = value ? "Creates an unpublished draft" : "Save a tint first";
  }
  function show(message,busy,label,handler) {
    locked = busy;
    start.disabled = locked || !outfitRev;
    status.textContent = message;
    status.title = id ?? "";
    action.disabled = editing && !locked;
    action.hidden = !label;
    action.style.display = label ? "flex" : "none";
    action.textContent = label ?? "";
    action.onclick = handler ?? null;
    // The tool that does what this button does now (Studio parity).
    if (handler===open) action.dataset.action = "char_job_review";
    else if (label==="Cancel bake") action.dataset.action = "char_job_cancel";
    else action.dataset.action = "char_job_status";
  }
  async function open() {
    show("Verifying draft…",true);
    try {
      const {character,lineage} = await post("job-review");
      if (signal.aborted) return;
      if (character!==char || lineage.job!==id || lineage.parent!==pins.rev ||
          lineage.inputs.glb!=="sha256:"+pins.model) throw Error();
      const bytes = await post("job-model",{id},true);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)).toHex();
      if (lineage.outputs.glb!=="sha256:"+digest) throw Error();
      if (!signal.aborted) review({lineage,bytes,preview:()=>post("job-preview",{id:lineage.job}),
        // The human's own click: the page key travels (keyed), as the Sprites export button sends it.
        plan:()=>apiFetch("plugin/characters/publish-plan",{method:"POST",body:{job:lineage.job,revision:lineage.revision},generation}),
        publish:planDigest=>apiFetch("plugin/characters/publish",{method:"POST",
          body:{job:lineage.job,revision:lineage.revision,planDigest},generation,keyed:true})});
      // Unsaved edits can keep this page: the draft stays one click away.
      if (!signal.aborted) show("Baked · "+lineage.revision.slice(0,13),false,"Review draft",open);
    } catch {
      show("Could not verify draft",false,"Retry review",open);
    }
  }
  async function run(route="job-status") {
    clearTimeout(timer);
    if (signal.aborted) return;
    show(route==="job-cancel" ? "Cancelling…" : "Checking bake…",true);
    try {
      // Literal routes: the Studio parity scan reads each write the page sends.
      const job = route==="job" ? await post("job",{id:char,action:"bake_tint",params:{...pins,outfitRev}})
        : route==="job-cancel" ? await post("job-cancel") : await post("job-status");
      if (job.char!==char || (route!=="job" && job.id!==id)) throw Error();
      id = job.id;
      try { sessionStorage.setItem(key,id); } catch {}
      if (signal.aborted) return;
      if (job.state==="done") {
        show("Baked · "+job.revision.slice(0,13),false,"Review draft",open);
      } else if (job.state==="failed" || job.state==="cancelled") {
        show(job.state==="cancelled" ? "Bake cancelled" : workerFailure(job.reason) ?? "Bake failed · "+job.reason,false);
      } else {
        const canCancel = job.state==="running" && !job.cancelRequested;
        show(job.cancelRequested ? "Cancellation requested" : canCancel ? "Baking jumper…" : "Saving revision…",
          true,canCancel && "Cancel bake",()=>run("job-cancel"));
        timer = setTimeout(()=>run(),1000);
      }
    } catch {
      if (route==="job") show("Start unconfirmed. Check jobs before retrying.",true);
      else show("Status unavailable",true,"Check again",()=>run());
    }
  }
  start.onclick = ()=>run("job");
  show("",false);
  if (id) run();
  return update;
}

// The render and the outfit draft have independent review histories.
function portraitPanel(panel,apiFetch,generation,signal,input) {
  const key = "characters.render."+generation+"."+input.id+"."+input.model;
  const box = document.createElement("section");
  box.innerHTML = `<strong>Rest pose · $0</strong>
    <small>Workspace model without preview edits</small>
    <button type="button" data-action="char_job">Render portrait</button>
    <small role="status"></small>
    <img hidden alt="Blender rest pose" style="width:100%;background:#e9e5de;border-radius:8px;margin-top:8px">`;
  panel.append(box);
  const button = box.querySelector("button"), status = box.querySelector("[role=status]");
  const image = box.querySelector("img");
  let id, timer;
  try { id = sessionStorage.getItem(key); } catch {}
  signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
  async function run(route="job-status") {
    clearTimeout(timer);
    if (signal.aborted) return;
    button.disabled = true;
    const post = (name,body={id})=>apiFetch("plugin/characters/"+name,{method:"POST",body,generation});
    try {
      const job = route==="job-render" ? await post("job-render",input)
        : route==="job-cancel" ? await post("job-cancel") : await post("job-status");
      if (signal.aborted) return;
      if (job.action!=="render" || job.char!==input.id || job.params.model!==input.model ||
          (route!=="job-render" && job.id!==id)) throw Error();
      id = job.id;
      try { sessionStorage.setItem(key,id); } catch {}
      image.hidden = true;
      status.title = id;
      if (job.state==="running") {
        status.textContent = job.cancelRequested ? "Cancelling…" : "Rendering in Blender…";
        button.textContent = "Cancel render";
        button.disabled = job.cancelRequested;
        button.onclick = ()=>run("job-cancel");
        button.dataset.action = "char_job_cancel";
        timer = setTimeout(()=>run(),1000);
        return;
      }
      if (job.state==="done") {
        const {png} = await post("job-image");
        image.src = "data:image/png;base64,"+png;
        await image.decode();
        image.hidden = false;
        status.textContent = "Blender · "+job.baseRev;
      } else status.textContent = job.state==="cancelled" ? "Render cancelled" :
        workerFailure(job.reason) ?? "Render failed · "+job.reason;
      reset();
    } catch {
      status.textContent = route==="job-render" ? "Could not start. Check for another running job." : "Render unavailable";
      if (route==="job-render") reset();
      else {
        button.disabled = false;
        button.textContent = "Check again";
        button.onclick = ()=>run();
        button.dataset.action = "char_job_status";
      }
    }
  }
  function reset() {
    button.disabled = false;
    button.textContent = "Render portrait";
    button.onclick = ()=>run("job-render");
    button.dataset.action = "char_job";
  }
  if (id) run();
  else reset();
}
