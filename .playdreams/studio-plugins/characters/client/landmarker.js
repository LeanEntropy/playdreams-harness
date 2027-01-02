// Module worker. Only anonymous scores and the frame time return to the editor.
let detector;
self.onmessage=async ({data})=>{
  const {bitmap,time}=data;
  try {
    if (!bitmap) {
      const url=(bytes,type="text/javascript")=>URL.createObjectURL(new Blob([bytes],{type}));
      const {FaceLandmarker}=await import(url(data.vision));
      detector=await FaceLandmarker.createFromOptions({
        wasmLoaderPath:url(data.loader),wasmBinaryPath:url(data.wasm,"application/wasm")
      },{
        baseOptions:{modelAssetBuffer:new Uint8Array(data.model)},
        runningMode:"VIDEO",numFaces:1,outputFaceBlendshapes:true
      });
      postMessage({ready:true});
      return;
    }
    const face=detector.detectForVideo(bitmap,time).faceBlendshapes[0];
    postMessage({time,scores:face && Object.fromEntries(face.categories.map(c=>[c.categoryName,c.score]))});
  } catch (error) {
    postMessage({error:error.message || "Inference failed"});
  } finally { bitmap?.close(); }
};
