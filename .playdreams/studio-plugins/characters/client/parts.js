import { compare } from "./compare.js";
import { pickClip } from "./clips.js";
import { requestPane } from "./requests.js";
import * as T from "three";
import { suggest,flood,elements,agreement } from "./segment.js";
import { brush,inside,lasso,ring } from "./selection.js";

const colors=["#95568e","#edb381","#328aa0","#eb7370","#575986","#a2cb65","#9e6140"];

export function partsPane(view) {
  const {panel,signal,mesh,api,params}=view;
  const url="plugin/characters/elements?"+params;
  let loading=false,editor;
  panel.textContent="Open Parts to suggest labels.";
  return async active=>{
    if (editor) return editor(active);
    if (!active || loading) return;
    loading=true;
    panel.textContent="Finding colour and bone regions...";
    try {
      // The project's colour priors. The seg-1 default applies when settings are unavailable.
      const [data,{autoPartsPalette}]=await Promise.all([api(url),
        api("plugin/characters/settings").catch(()=>({}))]);
      if (signal.aborted) return;
      if (panel.hidden) { loading=false; return; }
      const {attributes:a,index}=mesh.geometry;
      if (!mesh.isSkinnedMesh || index.count!==data.faces*3 || a.joints_1) throw Error();
      const rgba=view.atlas() ?? readAtlas(mesh.material.map.image);
      const weights=a.skinWeight.array;
      const result=suggest({positions:a.position.array,uv:a.uv.array,indices:index.array,
        skin:[{weights,joints:a.skinIndex.array,scale:weights instanceof Float32Array?1:2**(8*weights.BYTES_PER_ELEMENT)-1}],
        bones:mesh.skeleton.bones.map(b=>b.name)},rgba,2048,autoPartsPalette);
      editor=build(view,result,data,url);
      editor(!panel.hidden);
    } catch {
      panel.textContent="Could not open this atlas or its draft. Reopen the revision to retry.";
      loading=false;
    }
  };
}

function readAtlas(image) {
  if (image.width!==2048 || image.height!==2048) throw Error();
  const c=document.createElement("canvas");
  c.width=c.height=2048;
  const ctx=c.getContext("2d");
  ctx.drawImage(image,0,0);
  return ctx.getImageData(0,0,2048,2048).data;
}

function build(view,result,data,url) {
  const {panel,signal,mesh,renderer,camera,canvas,controls,draw,bar,api,edits}=view;
  const {graph,confidence,groups,suggestedBy}=result;
  const original=mesh.geometry, material=mesh.material;
  const geo=original.toNonIndexed(), count=data.faces;
  const rgb=new T.Float32BufferAttribute(new Float32Array(count*9),3);
  const ids=new T.Uint8BufferAttribute(new Uint8Array(count*9),3,true);
  const overlay=new T.MeshLambertMaterial({vertexColors:true,side:material.side});
  const picking=new T.MeshBasicMaterial({vertexColors:true,side:material.side,toneMapped:false,fog:false});
  const centres=graph.map((_,i)=>{
    const centre=new T.Vector3();
    for (let k=0;k<3;k++) {
      const id=i+1;
      ids.array.set([id&255,(id>>8)&255,id>>16],9*i+k*3);
      centre.add(new T.Vector3().fromBufferAttribute(geo.attributes.position,3*i+k));
    }
    return centre.divideScalar(3);
  });
  geo.setAttribute("color",rgb);
  let selected=new Set(), labels=Uint8Array.from(data.labels??result.labels), active=false;
  let previous=data.previous,saved=data.labels,history=[],cursor=0,busy=false,stroke;
  const caption=canvas.parentNode.querySelector("figcaption");
  const trace=document.createElement("canvas");
  trace.style.cssText="position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
  canvas.after(trace);
  panel.innerHTML=`<strong>Part labels</strong>
    <small>Suggestion confidence ranges from amber (low) to green (high).</small>
    <select data-local aria-label="Parts overlay"><option>Labels</option><option>Confidence</option><option>Texture</option></select>
    <section></section><small>Choose a part to select its faces.</small>
    <select data-action="char_select" aria-label="Selection tool"><option>Orbit</option><option>Click</option><option>Flood</option><option>Brush</option><option>Lasso</option></select>
    <label hidden>Brush radius <input data-action="char_select" type="range" min="1" max="12" value="4"> cm</label>
    <label hidden><input data-action="char_select" type="checkbox"> Select through</label>
    <section><button data-action="char_select">Grow</button><button data-action="char_select">Shrink</button><button data-action="char_select">Clear</button><button data-local>Rest pose</button></section>
    <strong></strong><section><select data-action="char_draft" aria-label="Assign part"></select><button data-action="char_draft">Assign</button>
    <button data-action="char_draft">Undo</button><button data-action="char_draft">Redo</button></section>
    <section><button data-action="char_draft">Save labels</button><button data-action="char_select">Save selection</button></section><small class="cs-selection"></small><small role="status"></small><button data-local>Compare open split</button><small class="cs-comparison"></small>`;
  const [mode,tool,target]=panel.querySelectorAll("select");
  const [radius,through]=panel.querySelectorAll("input");
  const [grow,shrink,clear,rest,assign,undo,redo,save,snapshot,compareButton]=panel.querySelectorAll("button");
  const status=panel.querySelector("[role=status]"), total=panel.querySelectorAll("strong")[1];
  let method="region",visibleOnly=false;
  const message=panel.querySelector(".cs-selection");
  const palette=elements.map(({name,label})=>{
    target.add(new Option(name,label));
    const b=document.createElement("button"), dot=document.createElement("i");
    dot.style.background=colors[label];
    b.append(dot,name+" "+Math.round(100*result.summary[label].confidence)+"%");
    b.onclick=()=>{
      method="element";visibleOnly=false;target.value=label;
      selected=new Set();
      labels.forEach((v,i)=>{if (v===label) selected.add(i);});
      refresh();
    };
    panel.querySelector("section").append(b);
    return new T.Color(colors[label]);
  });
  const warm=new T.Color("#ff9829"),cool=new T.Color("#159671"), highlight=new T.Color("#fffcb2");
  const dirty=()=>!saved || labels.some((v,i)=>saved[i]!==v);
  const review=document.createElement("details");
  review.innerHTML=`<summary>Review saved labels</summary><small></small>
    <button data-local>Highlight changes</button>
    <p>Check each part against Texture. Accept only if the saved labels look correct. Downloading keeps your decision on this device.</p>
    <button data-local>Accept and download report</button>`;
  mode.after(review);
  const [changes,accept]=review.querySelectorAll("button");
  const summary=review.querySelector("small");
  let baseline=data.baseline,score,compared;
  function updateReview() {
    changes.disabled=accept.disabled=true;
    if (!review.open) return;
    if (busy || dirty() || !baseline) {
      summary.textContent=busy?"Saving…":dirty()?"Save labels before reviewing.":"Original suggestion unavailable for this draft.";
      return;
    }
    if (compared!==previous) {
      score=agreement({graph,elements,labels:baseline.labels},{elements,labels:saved});
      compared=previous;
    }
    const changed=Math.round(count*(1-score.accuracy));
    summary.textContent=`${count-changed} of ${count} faces match the original suggestion (${(100*score.accuracy).toFixed(2)}%). ${changed} changed.`;
    changes.disabled=!changed;
    accept.disabled=false;
  }
  review.ontoggle=updateReview;
  changes.onclick=()=>{
    method="region";visibleOnly=false;selected.clear();
    saved.forEach((v,i)=>{if (v!==baseline.labels[i]) selected.add(i);});
    mode.value="Labels";refresh();
  };
  accept.onclick=()=>{
    const query=new URLSearchParams(view.params);
    const lines=["3D Character Studio • Accepted part labels",new Date().toISOString(),
      query.get("id")+" / "+query.get("rev"),"Model "+query.get("sha"),"Topology "+data.topoHash,
      "Suggestion "+baseline.labelsSha,"Accepted "+previous,summary.textContent,
      ...score.perElement.map(row=>row.id+" "+row.correct+"/"+row.total),
      "Boundary faces matched "+score.boundary.exact+"/"+score.boundary.predicted,
      "Mean distance in rings "+(score.boundary.meanRings??"unavailable"),
      "Unreachable "+score.boundary.unreachable];
    const link=document.createElement("a");
    link.download="part-label-review.txt";
    link.href=URL.createObjectURL(new Blob([lines.join("\n")],{type:"text/plain"}));
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  };
  function refresh() {
    updateReview();
    total.textContent=selected.size.toLocaleString("en-US")+" faces selected";
    grow.disabled=shrink.disabled=clear.disabled=!selected.size;
    assign.disabled=busy || !selected.size;
    undo.disabled=busy || !cursor;
    redo.disabled=busy || cursor===history.length;
    compareButton.disabled=busy || dirty() || new Set(labels).size<2;
    snapshot.disabled=busy || !data.generation || !selected.size || dirty();
    snapshot.title=dirty()?"Save labels first":"Save highlighted faces with a screenshot";
    save.disabled=busy || !data.generation || !dirty();
    status.textContent=busy?"Saving...":!data.generation?"Read only":dirty()?"Unsaved labels":"Draft saved";
    // Suggestions nobody touched are not an edit.
    edits.set("parts","Part labels",saved?dirty():cursor>0);
    if (!active) return;
    const color=new T.Color();
    for (let i=0;i<count;i++) {
      if (selected.has(i)) color.copy(highlight);
      else if (mode.value==="Confidence") color.lerpColors(warm,cool,confidence[i]);
      else color.copy(palette[labels[i]]);
      for (let k=0;k<3;k++) color.toArray(rgb.array,i*9+k*3);
    }
    rgb.needsUpdate=true;
    const texture=mode.value==="Texture";
    mesh.geometry=texture?original:geo;
    mesh.material=texture?material:overlay;
    draw();
  }
  compareButton.onclick=async()=>{
    const info=panel.querySelector(".cs-comparison");
    info.textContent="Rendering pairs...";
    busy=true;refresh();
    try { await compare(view,labels); info.textContent=""; }
    catch { info.textContent="Unable to compare this model or pose."; }
    finally { busy=false;if (!signal.aborted) refresh(); }
  };
  mode.onchange=refresh;
  grow.onclick=()=>{method="region";visibleOnly=false;selected=ring(graph,selected,true);refresh();};
  shrink.onclick=()=>{method="region";visibleOnly=false;selected=ring(graph,selected,false);refresh();};
  clear.onclick=()=>{selected.clear();refresh();};
  rest.onclick=()=>{
    const clip=bar.querySelector("select");
    if (clip) pickClip(clip,0);
  };
  function configure() {
    controls.enabled=!active || tool.value==="Orbit";
    canvas.style.cursor=controls.enabled?"":"crosshair";
    radius.parentNode.hidden=tool.value!=="Brush";
    through.parentNode.hidden=tool.value!=="Lasso";
    if (active) caption.textContent=controls.enabled?"Drag to orbit":tool.value+" / Shift to add";
  }
  tool.onchange=()=>{if (["Brush","Lasso"].includes(tool.value)) rest.click(); configure();};
  radius.oninput=()=>radius.nextSibling.textContent=" "+radius.value+" cm";
  radius.oninput();
  assign.onclick=()=>{
    const to=Number(target.value),before=labels,after=labels.slice(),freq=new Map();
    for (const i of selected) if (labels[i]!==to) {
      freq.set(labels[i],(freq.get(labels[i])??0)+1);
      after[i]=to;
    }
    if (!freq.size) return;
    const method=tool.value.toLowerCase();
    const edits=[...freq].map(([from,faces])=>({from:elements[from].id,to:elements[to].id,faces,
      tool:["brush","lasso","click"].includes(method)?method:"fill",at:new Date().toISOString()}));
    history.splice(cursor++,Infinity,{before,after,edits});
    labels=after;
    selected.clear();
    refresh();
  };
  undo.onclick=()=>{labels=history[--cursor].before;refresh();};
  redo.onclick=()=>{labels=history[cursor++].after;refresh();};
  let checkpoint=[];
  save.onclick=async()=>{
    busy=true;refresh();
    try {
      let common=0;
      while (common<cursor && history[common]===checkpoint[common]) common++;
      const reverse=checkpoint.slice(common).reverse().flatMap(row=>row.edits.map(e=>({
        ...e,from:e.to,to:e.from,at:new Date().toISOString()
      })));
      const edits=reverse.concat(history.slice(common,cursor).flatMap(row=>row.edits));
      const response=await api(url,{method:"POST",generation:data.generation,
        body:{previous,initial:previous===null?[...result.labels]:undefined,labels:[...labels],topoHash:data.topoHash,edits,suggestedBy}});
      if (previous===null) baseline={labels:result.labels,labelsSha:response.initialSha};
      previous=response.labelsSha;
      saved=labels;
      checkpoint=history.slice(0,cursor);
      cards();
      busy=false;refresh();
    } catch {
      busy=false;refresh();
      status.textContent="Save refused. Check the checkout and reload if the draft changed.";
    }
  };

  const cards=requestPane(view,data.generation,({record,faces})=>{
    if (busy || dirty() || record.labelsSha!==previous) throw Error();
    const pose=record.view, clip=bar.querySelector("select");
    const index=pose.restPose?-1:view.clips.findIndex(c=>c.name===pose.clip);
    if (clip) {
      pickClip(clip,index+1);
      if (!pose.restPose) view.player.seek(pose.time/view.clips[index].duration);
    }
    camera.position.fromArray(pose.camera);
    controls.target.fromArray(pose.target);
    camera.fov=pose.fov;
    camera.updateProjectionMatrix();
    controls.update();
    method=record.mode;
    visibleOnly=record.visibleOnly;
    selected=new Set(faces);
    mode.value="Labels";
    refresh();
  },({record,faces})=>{
    if (record.labelsSha!==previous || dirty()) throw Error();
    const selected=new Set(faces);
    let hand=0,near=0,picked=0;
    result.cream.forEach((match,i)=>{
      if (!match || elements[saved[i]].id==="top") return;
      if (elements[saved[i]].id==="hands") hand++;
      if (graph[i].some(n=>elements[saved[n.face]].id==="top")) near++;
      if (selected.has(i)) picked++;
    });
    return {hand,near,picked};
  });

  snapshot.onclick=async()=>{
    busy=true;
    const prior=mode.value;
    message.textContent="";
    try {
      // Draw the highlight even if the texture was being inspected.
      if (prior==="Texture") mode.value="Labels";
      refresh();
      const image=document.createElement("canvas"), scale=Math.min(1,560/Math.max(canvas.width,canvas.height));
      image.width=Math.max(1,Math.round(canvas.width*scale));
      image.height=Math.max(1,Math.round(canvas.height*scale));
      image.getContext("2d").drawImage(canvas,0,0,image.width,image.height);
      const body={faces:[...selected],mode:method,visibleOnly,labelsSha:previous,topoHash:data.topoHash,
        view:{camera:camera.position.toArray(),target:controls.target.toArray(),fov:camera.fov,...view.player.pose()},
        png:image.toDataURL("image/png").split(",")[1]};
      mode.value=prior;refresh();
      const result=await api("plugin/characters/selections?"+view.params,{method:"POST",generation:data.generation,body});
      cards(result.id);
      message.textContent="Saved "+result.element+" selection ("+result.count+" faces) "+result.id.slice(0,12);
    } catch {
      message.textContent="Selection refused. Check the draft and reload.";
    } finally {
      busy=false;
      if (!signal.aborted) refresh();
    }
  };

  // Render the skinned mesh alone into a linear, single-sample depth target.
  function visibility(w,h) {
    const target=new T.WebGLRenderTarget(w,h), pixels=new Uint8Array(w*h*4);
    const prior=renderer.getRenderTarget(),oldGeo=mesh.geometry,oldMat=mesh.material;
    try {
      mesh.geometry=geo;mesh.material=picking;
      geo.setAttribute("color",ids);
      renderer.setRenderTarget(target);
      renderer.render(mesh,camera);
      renderer.readRenderTargetPixels(target,0,0,w,h,pixels);
    } finally {
      renderer.setRenderTarget(prior);target.dispose();
      geo.setAttribute("color",rgb);
      mesh.geometry=oldGeo;mesh.material=oldMat;
    }
    const read=p=>(pixels[p]|pixels[p+1]<<8|pixels[p+2]<<16)-1;
    const visible=new Set();
    for (let p=0;p<pixels.length;p+=4) visible.add(read(p));
    return {visible,pick:(x,y)=>x<0||x>=w||y<0||y>=h?-1:read(4*((h-1-y)*w+x))};
  }
  function point(e) {
    const r=canvas.getBoundingClientRect();
    return [(e.clientX-r.left)*canvas.width/r.width,(e.clientY-r.top)*canvas.height/r.height];
  }
  function move(e) {
    if (!stroke || e.pointerId!==stroke.id) return;
    const [x,y]=point(e);
    if (tool.value==="Brush") {
      const start=stroke.pick(Math.floor(x),Math.floor(y));
      if (start>=0) for (const i of brush(graph,centres,start,radius.value/100,stroke.visible)) selected.add(i);
      refresh();
    } else {
      stroke.points.push([x,y]);
      const ctx=trace.getContext("2d");
      ctx.lineTo(x,y);ctx.stroke();
    }
  }
  canvas.addEventListener("pointerdown",e=>{
    if (!active || controls.enabled || e.button!==0 || stroke) return;
    method=e.shiftKey && selected.size?"region":tool.value.toLowerCase();
    visibleOnly=method==="brush" || method==="click" || (method==="lasso" && !through.checked);
    if (!e.shiftKey) selected.clear();
    const w=canvas.width,h=canvas.height;
    if (["Click","Flood"].includes(tool.value)) {
      const [x,y]=point(e),ray=new T.Raycaster();
      mesh.computeBoundingSphere();
      ray.setFromCamera(new T.Vector2(2*x/w-1,1-2*y/h),camera);
      const hit=ray.intersectObject(mesh,false)[0];
      if (hit) for (const i of tool.value==="Click"?[hit.faceIndex]:flood(graph,groups,hit.faceIndex)) selected.add(i);
      refresh();return;
    }
    rest.click();configure();
    mesh.computeBoundingSphere();
    stroke={id:e.pointerId,points:[],...visibility(w,h)};
    canvas.setPointerCapture(e.pointerId);
    trace.width=w;trace.height=h;
    const ctx=trace.getContext("2d");
    ctx.beginPath();ctx.moveTo(...point(e));ctx.strokeStyle="#fffcad";ctx.lineWidth=2;
    move(e);
  },{signal});
  canvas.addEventListener("pointermove",move,{signal});
  function end() {stroke=null;trace.width=1;}
  canvas.addEventListener("pointercancel",end,{signal});
  canvas.addEventListener("pointerup",e=>{
    if (!stroke || stroke.id!==e.pointerId) return;
    const {width:w,height:h}=canvas;
    if (tool.value==="Lasso") {
      if (through.checked) centres.forEach((centre,i)=>{
        const p=centre.clone().applyMatrix4(mesh.matrixWorld).project(camera);
        if (inside(stroke.points,(p.x+1)*w/2,(1-p.y)*h/2)) selected.add(i);
      });
      else for (const i of lasso(stroke.points,w,h,stroke.pick)) selected.add(i);
    }
    end();refresh();
  },{signal});
  signal.addEventListener("abort",()=>{
    mesh.geometry=original;mesh.material=material;controls.enabled=true;canvas.style.cursor="";
    trace.remove();geo.dispose();overlay.dispose();picking.dispose();
  },{once:true});
  let priorCaption;
  return enabled=>{
    if (enabled===active) return;
    active=enabled;
    if (active) priorCaption=caption.textContent;
    else {
      end();mesh.geometry=original;mesh.material=material;
      caption.textContent=priorCaption;draw();
    }
    configure();refresh();
  };
}
