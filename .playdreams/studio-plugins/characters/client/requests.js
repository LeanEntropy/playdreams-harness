import { workerFailure } from "./jobs.js";
import { compare } from "./compare.js";

export function requestPane(view,generation,replay,colour) {
  const {panel,api,params,signal,edits}=view;
  const box=document.createElement("details");
  box.innerHTML=`<summary>Request a fix</summary>
    <select data-action="char_request_status" aria-label="Saved selection or request"></select>
    <small></small><img alt="Saved selection" hidden style="width:100%;max-height:190px;object-fit:contain">
    <button data-action="char_request_status">Show me</button>
    <button data-action="char_request" hidden>Diagnose ($0)</button><small class="cs-report" style="white-space:pre-line"></small>
    <button data-action="char_request" hidden>Rebake top draft ($0)</button>
    <div><select data-action="char_request" aria-label="Fix type"></select>
    <select data-action="char_request" aria-label="Proposed provider">
      <option value="blender">Blender ($0)</option><option value="manual">Manual</option>
      <option value="jen">Jen (approval required)</option><option value="tripo">Tripo (approval required)</option>
    </select><small>Filing only. No job or charge.</small></div>
    <ol style="padding-left:18px;overflow-wrap:anywhere"></ol>
    <textarea data-action="char_request" aria-label="Fix note" placeholder="Describe the change" rows="3" maxlength="1500" style="width:100%;box-sizing:border-box;font:inherit"></textarea>
    <button data-action="char_request">File request</button><small role="status"></small>`;
  panel.append(box);
  const [pick,type,provider]=box.querySelectorAll("select");
  const [show,diagnose,bake,submit]=box.querySelectorAll("button");
  const note=box.querySelector("textarea"),log=box.querySelector("ol"),img=box.querySelector("img");
  const info=box.querySelector("small"),status=box.querySelector("[role=status]");
  const options=box.querySelector("div");
  for (const key of ["detach-split","re-weight","extend-region","shrink-region","recolour","retexture","smooth","fix-clipping","other"])
    type.add(new Option(key==="detach-split"?"Detach / split":key[0].toUpperCase()+key.slice(1).replace("-"," "),key));
  type.onchange=()=>provider.value=type.value==="retexture"?"jen":type.value==="other"?"manual":"blender";
  const call=body=>api("plugin/characters/requests?"+params,{method:"POST",generation,body});
  const unsent=()=>edits.set("note","Fix request note",!!note.value.trim());
  note.oninput=unsent;
  let version=0,shown="";
  async function load(key) {
    const serial=++version;
    show.disabled=submit.disabled=pick.disabled=true;
    const report=box.querySelector(".cs-report");
    report.textContent="";
    bake.hidden=diagnose.hidden=true;
    img.hidden=true;
    log.replaceChildren();
    status.textContent="";
    info.textContent="Loading...";
    try {
      const {selections,cards}=await call({op:"list"});
      if (serial!==version || signal.aborted) return;
      pick.replaceChildren();
      for (const row of cards) pick.add(new Option(row.state+" / "+row.type+" / "+row.id.slice(3,10),row.id));
      for (const row of selections) pick.add(new Option(row.element+" / "+row.id.slice(4,11)+" / "+row.state,row.id));
      if (key) pick.value=key;
      shown=pick.value;
      if (!pick.value) {info.textContent="Save a selection first.";return;}
      const card=cards.find(c=>c.id===pick.value);
      const selection=card?.selection??pick.value;
      const item=await call({op:"show",selection});
      const result=card?await call({op:"status",request:card.id}):null;
      if (serial!==version || signal.aborted) return;
      const {record,state,png}=item;
      info.textContent=[record.element,record.rev,record.view.clip||"Rest pose",record.view.time.toFixed(2)+" s",
        card?.type,card?.provider,state].filter(Boolean).join(" / ");
      img.src="data:image/png;base64,"+png;
      img.hidden=false;
      options.hidden=!!card;
      submit.textContent=card?"Add note":"File request";
      for (const entry of result?.history??[]) {
        const li=document.createElement("li");
        li.textContent=entry.actor.type+" ("+new Date(entry.at).toLocaleString()+") "+entry.note;
        log.append(li);
        if (entry.ev==="attempt") {
          const detail=document.createElement("small");
          li.append(detail);
          const update=(jobState,revision,reason)=>{
            detail.textContent=entry.job+" / "+(workerFailure(reason) ?? jobState)+(revision?" / "+revision:"");
            if (jobState==="done" && state!=="stale") {
              const button=document.createElement("button");
              button.textContent="Compare draft";
              li.append(button);
              button.onclick=async()=>{
                button.disabled=true;
                status.textContent="Checking draft...";
                const post=(route,binary=false)=>api("plugin/characters/"+route,
                  {method:"POST",generation,body:{id:entry.job},binary});
                const digest=async bytes=>"sha256:"+new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)).toHex();
                try {
                  const {character,lineage}=await post("job-review");
                  if (character!==params.get("id") || lineage.job!==entry.job || lineage.revision!==revision ||
                      lineage.parent!==record.rev || lineage.inputs.glb!==await digest(view.bytes) ||
                      lineage.inputs.repair?.request!==card.id || lineage.inputs.repair.base!==record.labelsSha) throw Error();
                  const bytes=await post("job-model",true);
                  if (lineage.outputs.glb!==await digest(bytes)) throw Error();
                  if (serial!==version || signal.aborted) return;
                  await compare(view,null,{bytes,revision,pose:record.view});
                  if (serial===version) status.textContent="";
                } catch {
                  if (serial===version) status.textContent="Cannot verify or display this draft. Reload to retry.";
                } finally {button.disabled=false;}
              };
            }
            if (["running","registering"].includes(jobState)) setTimeout(async()=>{
              if (serial!==version || signal.aborted) return;
              try {
                const job=await api("plugin/characters/job-status",{method:"POST",generation,body:{id:entry.job}});
                update(job.state,job.revision,job.reason);
              } catch {detail.textContent="Reload to check "+entry.job;}
            },800);
          };
          update(entry.state,entry.draftRev,entry.reason);
        }
      }
      show.disabled=submit.disabled=state==="stale";
      if (state==="stale") status.textContent="The revision or labels changed. Save a fresh selection.";
      diagnose.hidden=!card || state==="stale" || !["detach-split","re-weight","extend-region"].includes(card.type);
      diagnose.disabled=diagnose.hidden;
      diagnose.onclick=async()=>{
        bake.hidden=diagnose.disabled=true;
        report.textContent="Checking skin and atlas...";
        try {
          const d=await call({op:"diagnose",request:card.id});
          if (serial!==version || signal.aborted) return;
          const c=colour(item);
          report.textContent=[
            "Saved map / mask "+d.mask.slice(0,8),
            "Top / "+d.weighted+" of "+d.vertices+" vertices have finger weights (peak "+(100*d.peak).toFixed(2)+"%). "+d.shared+" share hand indices.",
            "Texture / "+c.hand+" hand faces resemble sweater colours. "+c.near+" similar faces border the top from outside. Review these colour estimates.",
            "Mask / "+d.uncovered+" of "+d.total+" exclusive top texels missed. "+d.spill+" texels on other parts. "+d.overlap+" shared texels.",
            "Selection / "+d.selectedMissing+" faces outside top ("+c.picked+" sweater colour matches). "+d.selectedMissed+" top faces with mask gaps."
          ].join("\n");
          if (card.type==="extend-region" && card.provider==="blender") {
            if (!d.outfitRev) report.textContent+="\nSave a coloured outfit and enable local jobs to rebake.";
            else {
              bake.hidden=bake.disabled=false;
              report.textContent+="\nReview the saved selection. Add "+d.selectedMissing+" faces to top and replace the entire jumper mask for "+d.jumper+" in a separate draft. Shared texels block the bake.";
              bake.onclick=async()=>{
                bake.disabled=diagnose.disabled=submit.disabled=pick.disabled=true;
                try {
                  await call({op:"rebake",request:card.id,mask:d.mask,outfitRev:d.outfitRev});
                  if (serial===version && !signal.aborted) await load(card.id);
                } catch {
                  if (serial===version) {
                    status.textContent="Bake unavailable. Check overlap, saved inputs and job history.";
                    diagnose.disabled=submit.disabled=pick.disabled=false;
                  }
                }
              };
            }
          }
        } catch {
          if (serial===version) report.textContent="Check the saved labels and active jumper mask, then reload.";
        } finally {if (serial===version) diagnose.disabled=false;}
      };
      show.onclick=()=>{
        try { replay(item);status.textContent="Saved pose restored."; }
        catch { status.textContent="Check unsaved labels or reload the revision."; }
      };
      submit.onclick=async()=>{
        if (!note.value.trim()) {note.focus();return;}
        submit.disabled=pick.disabled=note.disabled=true;
        try {
          const response=await call(card?{op:"note",request:card.id,note:note.value}:
            {op:"file",selection,type:type.value,provider:provider.value,note:note.value});
          note.value="";
          unsent();
          await load(response.id);
        } catch {status.textContent="Request refused. Check the selection and reload.";}
        finally {note.disabled=false;pick.disabled=false;}
      };
    } catch {if (serial===version) info.textContent="Could not read requests. Check the checkout.";}
    finally {if (serial===version) pick.disabled=false;}
  }
  pick.onchange=()=>{
    const key=pick.value;
    pick.value=shown;
    edits.leave(()=>{ pick.value=key; note.value=""; load(key); },"open the other item",["note"]);
  };
  box.ontoggle=()=>{if (box.open && !pick.length) load();};
  return key=>{if (key || box.open) load(key || pick.value);};
}

