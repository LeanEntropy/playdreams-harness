// Supply a freshly evaluated local body rotation on each seek, in glTF xyzw.
export function applyHeadOffset(track,time,body) {
  const frame=Math.max(0,Math.min(track.frames.length-1,time*track.fps));
  const i=Math.floor(frame),t=frame-i;
  const a=track.frames[i],b=track.frames[i+1]??a;
  // Offsets come from bounded angles (+/-45 degrees) on the same hemisphere.
  const dot=a.reduce((sum,v,j)=>sum+v*b[j],0);
  const theta=Math.acos(Math.min(1,dot));
  const scale=k=>theta<1e-7?k:Math.sin(k*theta)/Math.sin(theta);
  const left=scale(1-t),right=scale(t);
  const [x,y,z,w]=a.map((v,j)=>v*left+b[j]*right);
  const [u,v,s,r]=body;
  return [r*x+u*w+v*z-s*y,r*y+v*w+s*x-u*z,r*z+s*w+u*y-v*x,r*w-u*x-v*y-s*z];
}

// Restore before the mixer runs. It may skip unchanged or untracked joints.
export function headOffsetDriver(track,readLocal,writeLocal) {
  let base;
  function reset() {
    if (!base) return;
    writeLocal(base);
    base=undefined;
  }
  return {
    seek(seconds,evaluateBody) {
      reset();
      evaluateBody?.();
      base=Array.from(readLocal());
      writeLocal(applyHeadOffset(track,seconds,base));
    },
    reset
  };
}

export function bakedMorphClip(offset,clips) {
  const matches=offset && clips.filter(c=>c.name===offset.name);
  const clip=matches?.length===1 && matches[0];
  if (clip && Number.isInteger(clip.duration) && clip.duration>=1 && clip.duration<=10 &&
      clip.tracks.length===1 && clip.tracks[0].name.endsWith(".morphTargetInfluences")) return clip;
}

export function headJoint(model) {
  const heads=[];
  model.traverse(node=>{
    if (node.isBone && /(?:^|[:_]|mixamorig)head$/i.test(node.name)) heads.push(node);
  });
  return heads.length===1?heads[0]:null;
}

export function morphTake(clip) {
  return {name:clip.name,dur:clip.duration,fps:100,frames:clip.tracks[0].times};
}

export function bakedHeadMotion(offset,baked,joint,associations) {
  const valid=offset.version===1 && offset.name===baked.name && offset.dur===baked.dur &&
    offset.fps===baked.fps && Number.isInteger(offset.node) && Array.isArray(offset.frames) &&
    offset.frames.length===baked.frames.length && offset.frames.every(q=>Array.isArray(q) &&
      q.length===4 && q.every(Number.isFinite) && Math.abs(Math.hypot(...q)-1)<1e-5 && q[3]>.5);
  if (valid && joint && associations?.get(joint)?.nodes===offset.node)
    return headOffsetDriver(offset,()=>joint.quaternion.toArray(),q=>joint.quaternion.fromArray(q));
}
