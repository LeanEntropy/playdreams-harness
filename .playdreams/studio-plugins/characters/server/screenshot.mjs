import { Worker, parentPort, workerData } from "node:worker_threads";
import { crc32, inflateSync } from "node:zlib";
import { png } from "./png.mjs";

function check(ok) { if (!ok) throw Error("Invalid selection PNG"); }
function decode(b,portrait) {
  check(b.toString("hex",0,8)==="89504e470d0a1a0a");
  let pos=8;
  function chunk() {
    const end=pos+8+b.readUInt32BE(pos);
    check(end+4<=b.length && crc32(b.subarray(pos+4,end))===b.readUInt32BE(end));
    const type=b.toString("latin1",pos+4,pos+8), data=b.subarray(pos+8,end);
    pos=end+4;
    return {type,data};
  }
  const {type,data}=chunk();
  check(type==="IHDR" && data.toString("hex",8)==="0806000000");
  const w=data.readUInt32BE(),h=data.readUInt32BE(4);
  check(w && h && w<=1600 && h<=1600);
  const parts=[];
  while (true) {
    const {type,data}=chunk();
    if (type==="IEND") {check(!data.length && pos===b.length);break;}
    if (type==="IDAT") parts.push(data);
    else check(["sRGB","pHYs","gAMA","cHRM"].includes(type));
  }
  const stride=w*4,length=h*(stride+1);
  const rows=inflateSync(Buffer.concat(parts),{maxOutputLength:length});
  check(rows.length===length);
  const rgba=Buffer.alloc(h*stride);
  for (let y=0,i=0,k=0;y<h;y++) {
    const filter=rows[k++];
    check(filter<=4);
    for (let x=0;x<stride;x++,i++) {
      const a=x>=4?rgba[i-4]:0,b=y?rgba[i-stride]:0,c=y && x>=4?rgba[i-stride-4]:0;
      let delta=[0,a,b,(a+b)>>1][filter];
      if (filter===4) {
        const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
        delta=pa<=pb && pa<=pc?a:pb<=pc?b:c;
      }
      rgba[i]=rows[k++]+delta;
    }
  }
  if (portrait) {
    // Loose vertices can skew Blender's framing. Center the visible silhouette.
    let left=w,right=-1,top=h,bottom=-1;
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      if (!rgba[y*stride+4*x+3]) continue;
      left=Math.min(left,x);
      right=Math.max(right,x);
      top=Math.min(top,y);
      bottom=Math.max(bottom,y);
    }
    check(right>=left);
    const centered=Buffer.alloc(rgba.length);
    const x=Math.floor((w-right+left-1)/2), y=Math.floor((h-bottom+top-1)/2);
    for (let row=top;row<=bottom;row++)
      rgba.copy(centered,(row-top+y)*stride+4*x,row*stride+4*left,row*stride+4*(right+1));
    return png(centered,w,h);
  }
  return png(rgba,w,h);
}

if (parentPort && workerData?.selectionPNG) parentPort.postMessage(decode(Buffer.from(workerData.selectionPNG),workerData.portrait));

let active=0;
export async function screenshot(encoded,portrait=false) {
  check(typeof encoded==="string" && encoded.length<=768*1024 && active<2);
  const selectionPNG=Buffer.from(encoded,"base64");
  check(selectionPNG.toString("base64")===encoded);
  const worker=new Worker(new URL(import.meta.url),{workerData:{selectionPNG,portrait},execArgv:[],
    resourceLimits:{maxOldGenerationSizeMb:48}});
  active++;
  let timer;
  try {
    return await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error("Screenshot timeout")),3000);
      worker.once("message",data=>resolve(Buffer.from(data)));
      worker.once("error",reject);
      worker.once("exit",()=>reject(Error("Screenshot worker stopped")));
    });
  } finally { clearTimeout(timer); await worker.terminate(); active--; }
}
