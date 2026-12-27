/** The box around every vertex that moves mostly with `joint` or a joint below it, in the shown pose.
 *  Null without enough of them to say where that part of the body ends. */
export function skinnedBox(T,model,joint) {
  const box=new T.Box3(),point=new T.Vector3(),below=new Set();
  joint.traverse(node=>below.add(node));
  let count=0;
  model.traverse(mesh=>{
    if (!mesh.isSkinnedMesh) return;
    const {skinIndex,skinWeight,position}=mesh.geometry.attributes,{bones}=mesh.skeleton;
    for (let i=0;i<position.count;i++) {
      let share=0;
      for (let k=0;k<4;k++) if (below.has(bones[skinIndex.getComponent(i,k)])) share+=skinWeight.getComponent(i,k);
      if (share<.5) continue;
      box.expandByPoint(mesh.getVertexPosition(i,point).applyMatrix4(mesh.matrixWorld));
      count++;
    }
  });
  return count<8 ? null : box;
}
