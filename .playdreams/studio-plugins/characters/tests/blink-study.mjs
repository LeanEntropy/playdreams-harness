import { atlasMesh } from "../server/parts-atlas.mjs";

// Legacy Hope only. Project eyelids in bind space so lash lines cross UV islands.
// Keep a sparse list of [pixel, opacity, red, green, blue] per anatomical eye.
export function lidMasks({indices,positions,uv},size=2048,style="normal") {
  const owners=new Uint8Array(size*size), masks=[new Map(),new Map()];
  const point=i=>[uv[2*i]*size,uv[2*i+1]*size];
  for(let i=0;i<indices.length;i+=3) {
    const [a,b,c]=indices.subarray(i,i+3);
    const [u,v]=point(a),[s,t]=point(b),[m,n]=point(c);
    const det=(s-u)*(n-v)-(m-u)*(t-v);
    if(!det) continue;
    for(let j=Math.floor(Math.min(v,t,n));j<Math.max(v,t,n);j++)
      for(let k=Math.floor(Math.min(u,s,m));k<Math.max(u,s,m);k++) {
        const p=k+.5-u,q=j+.5-v;
        const B=(p*(n-v)-q*(m-u))/det,C=(q*(s-u)-p*(t-v))/det,A=1-B-C;
        if(Math.min(A,B,C)<0) continue;
        const id=j*size+k;
        owners[id]++;
        const coord=h=>1000*(A*positions[3*a+h]+B*positions[3*b+h]+C*positions[3*c+h]);
        if(coord(2)>-110) continue;
        const x=coord(0)+1,y=coord(1)-1445,dx=Math.abs(x)-37;
        if(typeof style==="number") {
          // Fixed outer patch across openings. Dimensions in bind-space mm.
          const v=y+63,r=Math.hypot(x/42,v/29);
          if(r>=1) continue;
          const edge=Math.hypot(x/33,v/style);
          const ink=Math.max(0,Math.min(1,.5+(1-edge)*style/2));
          masks[0].set(id,[Math.min(1,(1-r)*5),209-184*ink,127-119*ink,95-80*ink]);
          continue;
        }
        if(style==="smirk" || style==="smile" || style==="frown") {
          // Fixed expressions only. The morphs also move these texels.
          const u=Math.abs(x)/37,v=y+60;
          if(u>=1 || Math.abs(v)>=20) continue;
          const arc=style==="frown"?5-12*u*u:
            style==="smirk" && x>0?0:9*u*u-4;
          const width=style==="smile"?9-4*u:5;
          const ink=Math.max(0,Math.min(1,(width-Math.abs(v-arc))/2));
          const alpha=Math.min(1,(1-u)*5,(20-Math.abs(v))/6);
          masks[0].set(id,[alpha,209-174*ink,127-115*ink,95-77*ink]);
          continue;
        }
        const r=(dx/27)**2+(y/15)**2;
        if(r>=1) continue;
        const lash=Math.abs(y+4-.011*dx*dx);
        const ink=Math.min(1,Math.max(0,(3.4-lash)/2.1))*Math.min(1,(27-Math.abs(dx))/6);
        if(style==="bright") {
          const line=ink*.75;
          masks[Number(x>0)].set(id,[Math.min(1,(1-r)*4),244-196*line,174-150*line,129-111*line]);
          continue;
        }
        const shade=Math.min(1,Math.max(0,(y+6)/18));
        const rgb=[207,130,94].map((v,h)=>(v-32*shade)*(1-ink)+[48,24,18][h]*ink);
        masks[Number(x>0)].set(id,[Math.min(1,(1-r)*3),...rgb]);
      }
  }
  // Grow two texels into unoccupied gutters for bilinear filtering.
  for(const mask of masks) for(const id of mask.keys()) if(owners[id]!==1) mask.delete(id);
  for(let ring=0;ring<2;ring++) {
    const next=new Map();
    for(const mask of masks) for(const [id,color] of mask)
      for(const k of [id-size,id+size,id-1,id+1]) {
        if(k<0 || k>=owners.length || owners[k] || Math.abs(k%size-id%size)>1) continue;
        const prev=next.get(k);
        next.set(k,prev && prev.mask!==mask ? {} : prev && prev.color[1]<color[1] ? prev : {mask,color});
      }
    for(const [k,{mask,color}] of next) {
      owners[k]=1;
      mask?.set(k,color);
    }
  }
  return masks.map(mask=>Array.from(mask,([id,color])=>[id,...color]));
}

export const blinkStudy=(bytes,bright=false)=>lidMasks(atlasMesh(bytes),2048,bright?"bright":"normal");
export function mouthPaint(bytes,opening=false) {
  const mesh=atlasMesh(bytes);
  const styles=opening?[6,13,21]:["smirk","smile","frown"];
  return styles.map(style=>lidMasks(mesh,2048,style)[0]);
}
