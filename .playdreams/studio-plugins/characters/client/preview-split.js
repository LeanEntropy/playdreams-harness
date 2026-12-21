import { elements } from "./segment.js";

// Mirror the open worker's stable triangle permutation for a transient preview.
// Only the index buffer changes. Never register or export these preview bytes.
export function previewSplit(bytes,labels) {
  const size=new DataView(bytes).getUint32(12,true);
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,size)));
  const mesh=doc.meshes[0], [p]=mesh.primitives, acc=doc.accessors[p.indices];
  const view=doc.bufferViews[acc.bufferView], length=labels.length*6;
  const codes=[...new Set(labels)].sort((a,b)=>a-b);
  if (codes.length<2 || mesh.primitives.length!==1 || acc.componentType!==5123 ||
      acc.count!==labels.length*3 || acc.byteOffset || view.byteStride || view.byteLength!==length ||
      acc.min || acc.max || p.extras) throw Error("Unsupported index layout");
  const bin=new Uint8Array(bytes,28+size), start=view.byteOffset??0;
  const reordered=bin.slice();
  let offset=0;
  mesh.primitives=codes.map((code,i)=>{
    const indices=i?doc.accessors.length:p.indices, byteOffset=offset;
    labels.forEach((label,f)=>{
      if (label!==code) return;
      reordered.set(bin.subarray(start+6*f,start+6*f+6),start+offset);
      offset+=6;
    });
    doc.accessors[indices]={...acc,byteOffset,count:(offset-byteOffset)/2};
    return {...p,indices,extras:{element:elements[code].id}};
  });
  const json=new TextEncoder().encode(JSON.stringify(doc)), padded=(json.length+3)&~3;
  const out=new Uint8Array(28+padded+bin.length);
  out.set(new Uint8Array(bytes,0,20));
  const header=new DataView(out.buffer);
  header.setUint32(8,out.length,true);
  header.setUint32(12,padded,true);
  out.fill(32,20,20+padded);
  out.set(json,20);
  out.set(new Uint8Array(bytes,20+size,8),20+padded);
  out.set(reordered,28+padded);
  return out.buffer;
}
