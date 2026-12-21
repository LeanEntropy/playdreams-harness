// jen-frame-picker-html — the self-contained frame scrubber embedded in the
// Companion frame-picker page.
//
// Replaces the upstream plugin's `make_frame_player.py` (Pillow) AND
// `find_event_frame.sh` (bash + ffmpeg drawtext contact sheets): both existed
// only so a human could READ a frame number off an image. Here the number is
// rendered live in the page, so there is nothing to burn in and nothing to tile,
// and the same widget serves the loop window and the event/commit frame.
//
// PNGs are embedded as data URIs, byte-for-byte — no re-encode, no JPEG, no
// Python. Pure string builder: no fs, so it is golden-testable.

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// `frames` is [{ name, buffer }] in playback order (buffer = the PNG bytes).
export function framesToDataUris(frames) {
  return frames.map((f) => `data:image/png;base64,${Buffer.from(f.buffer).toString("base64")}`);
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:14px/1.45 system-ui,sans-serif;background:#14161c;color:#e8e9ee}
.wrap{max-width:760px;margin:0 auto;padding:14px}
.stage{background:#0b0c10;border:1px solid #2a2e3a;border-radius:8px;display:flex;
 align-items:center;justify-content:center;min-height:260px;overflow:hidden}
.stage img{max-width:100%;max-height:56vh;image-rendering:pixelated;display:block}
.read{display:flex;gap:14px;align-items:baseline;margin:10px 0 6px;flex-wrap:wrap}
.num{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums}
.tag{background:#232838;border-radius:5px;padding:2px 8px;font-size:12px}
.tag b{font-variant-numeric:tabular-nums}
input[type=range]{width:100%}
.row{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}
button{background:#2c3142;color:#e8e9ee;border:1px solid #3a4055;border-radius:6px;
 padding:6px 11px;cursor:pointer;font:inherit}
button:hover{background:#39405a}
button.on{background:#4c6ef5;border-color:#4c6ef5}
.answer{margin-top:12px;padding:9px 11px;background:#1b2030;border:1px solid #2f3550;
 border-radius:6px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14px}
.hint{color:#98a0b5;font-size:12px;margin:6px 0 0}
`;

// The scrubber's client script. Kept dependency-free and inline so the page
// works from file://, from companion-serve, and from the hosted R2 snapshot.
const JS = `
const F=window.__FRAMES__,N=F.length;let i=0,playing=true,inF=1,outF=N,ranged=false,pp=false,seam=null,acc=0,last=0;
const img=document.getElementById('f'),num=document.getElementById('n'),ans=document.getElementById('a');
const tIn=document.getElementById('ti'),tOut=document.getElementById('to'),sl=document.getElementById('s');
const fps=window.__FPS__;
function order(){const a=[];for(let k=inF-1;k<=outF-1;k++)a.push(k);
 if(pp)for(let k=outF-2;k>=inF;k--)a.push(k);return a;}
function show(k){i=k;img.src=F[k];num.textContent=(k+1)+' / '+N;sl.value=String(k);}
function render(){tIn.textContent=inF;tOut.textContent=outF;
 ans.textContent='in='+inF+'  out='+outF+'  frames='+(outF-inF+1)+'  pingpong='+(pp?'yes':'no')+'  fps='+fps;}
function step(ts){if(!last)last=ts;const dt=(ts-last)/1000;last=ts;
 if(playing){acc+=dt;const iv=1/fps;while(acc>=iv){acc-=iv;
  if(seam!==null){seam=seam===0?1:0;show(seam===0?outF-1:inF-1);}
  else if(ranged){const o=order();const p=(o.indexOf(i)+1)%o.length;show(o[p]);}
  else show((i+1)%N);}}
 requestAnimationFrame(step);}
document.getElementById('p').onclick=e=>{playing=!playing;e.target.textContent=playing?'pause':'play';};
document.getElementById('lt').onclick=()=>{i=Math.max(0,i-1);show(i);playing=false;};
document.getElementById('gt').onclick=()=>{i=Math.min(N-1,i+1);show(i);playing=false;};
document.getElementById('mi').onclick=()=>{inF=i+1;if(outF<inF)outF=inF;render();};
document.getElementById('mo').onclick=()=>{outF=i+1;if(inF>outF)inF=outF;render();};
document.getElementById('rg').onclick=e=>{ranged=!ranged;seam=null;e.target.classList.toggle('on',ranged);};
document.getElementById('pp').onclick=e=>{pp=!pp;e.target.classList.toggle('on',pp);render();};
document.getElementById('sk').onclick=e=>{seam=seam===null?0:null;e.target.classList.toggle('on',seam!==null);};
sl.oninput=e=>{playing=false;show(Number(e.target.value));};
document.addEventListener('keydown',e=>{const k=e.key.toLowerCase();
 if(k==='i')document.getElementById('mi').click();else if(k==='o')document.getElementById('mo').click();
 else if(k==='p')document.getElementById('pp').click();else if(k===' '){e.preventDefault();document.getElementById('p').click();}
 else if(k==='arrowleft')document.getElementById('lt').click();else if(k==='arrowright')document.getElementById('gt').click();});
show(0);render();requestAnimationFrame(step);
`;

// The whole page. `context` is the self-describing string that says what this
// clip is and where it is headed, so the pick can be applied where it came from.
export function buildPickerHtml({ title, context, fps = 12, dataUris = [] }) {
  if (dataUris.length === 0) throw new Error("frame picker: no frames");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="wrap">
<div class="stage"><img id="f" alt="frame"></div>
<div class="read"><span class="num" id="n">1 / ${dataUris.length}</span>
<span class="tag">IN <b id="ti">1</b></span><span class="tag">OUT <b id="to">${dataUris.length}</b></span>
<span class="tag">${esc(fps)} fps</span></div>
<input id="s" type="range" min="0" max="${dataUris.length - 1}" value="0" step="1">
<div class="row">
<button id="p">pause</button><button id="lt">&larr;</button><button id="gt">&rarr;</button>
<button id="mi">mark IN (i)</button><button id="mo">mark OUT (o)</button>
<button id="rg">loop range</button><button id="pp">ping-pong (p)</button><button id="sk">check seam</button>
</div>
<div class="answer" id="a"></div>
<p class="hint">Scrub to the first good frame and press <b>i</b>; scrub to the last and press <b>o</b>.
Turn on <b>loop range</b> to watch just that window, and <b>check seam</b> to see whether the wrap pops.
For an attack clip, park on the frame where the action <b>commits</b> and read its number off the counter.
Then type the numbers into the questions below this player.</p>
<p class="hint">${esc(context ?? "")}</p>
</div>
<script>window.__FPS__=${Number(fps) || 12};window.__FRAMES__=${JSON.stringify(dataUris)};</script>
<script>${JS}</script>
</body></html>
`;
}
