// What a fitted view has to show: the model's own shape at rest, and how far its clips move it.
const SIDES = [-1,0,1].flatMap(x=>[-1,0,1].flatMap(y=>[-1,0,1].map(z=>[x,y,z]))).filter(side=>side.some(Boolean));
const MOMENTS = 8;

/** Both are lists of [x, y, z, x, y, z, ...] from `middle`: `rest` has up to 20,000 points of the model,
 *  `moving` where its outermost points go in the clips. Without a mesh, `rest` is the box. */
export function outline(T,{model,clips,box,middle}) {
  const rest = [], moving = [], at = new T.Vector3(), best = SIDES.map(()=>({far:-Infinity}));
  const place = (list,mesh,index)=>{
    mesh.getVertexPosition(index,at).applyMatrix4(mesh.matrixWorld).sub(middle);
    list.push(at.x,at.y,at.z);
  };
  model.traverse(mesh=>{
    const count = mesh.isMesh && !mesh.isInstancedMesh ? mesh.geometry.attributes.position.count : 0;
    for (let index=0, step=Math.ceil(count/20000); index<count; index+=step) {
      place(rest,mesh,index);
      SIDES.forEach(([x,y,z],i)=>{
        const far = at.x*x+at.y*y+at.z*z;
        if (far>best[i].far) best[i] = {far,mesh,index};
      });
    }
  });
  if (!rest.length) {
    for (const x of [box.min.x,box.max.x]) for (const y of [box.min.y,box.max.y]) for (const z of [box.min.z,box.max.z])
      rest.push(x-middle.x,y-middle.y,z-middle.z);
    return {rest,moving};
  }
  const mixer = new T.AnimationMixer(model);
  for (const clip of clips) {
    if (!(clip.duration>0)) continue;
    const action = mixer.clipAction(clip).play();
    for (let i=0; i<MOMENTS; i++) {
      action.time = clip.duration*i/MOMENTS;
      mixer.update(0);
      model.updateMatrixWorld(true);
      for (const {mesh,index} of best) place(moving,mesh,index);
    }
    action.stop();
  }
  mixer.uncacheRoot(model);
  model.updateMatrixWorld(true);
  return {rest,moving};
}

/** How many pixels of the stage the caption and the camera buttons cover, above and below. */
export function covered(figure,foot) {
  const rows = [...foot.querySelectorAll(".cs-views,.cs-look-switch")].map(row=>row.offsetHeight);
  return {
    top:figure.clientWidth<440 ? 48 : 14, // on a wider stage the caption is beside the model
    bottom:rows.reduce((sum,height)=>sum+(height && height+6),16),
  };
}
