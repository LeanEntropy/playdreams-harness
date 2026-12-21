import { crc32, deflateSync } from "node:zlib";

export function png(rgba,width,height) {
  function chunk(name,data) {
    const b = Buffer.alloc(data.length+12);
    b.writeUInt32BE(data.length);
    b.write(name,4);
    b.set(data,8);
    b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);
    return b;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height,4);
  header.set([8,6],8);
  const stride = width*4, rows = Buffer.alloc(rgba.length+height);
  for (let i=0;i<height;i++) rows.set(rgba.subarray(i*stride,(i+1)*stride),i*(stride+1)+1);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a","hex"),chunk("IHDR",header),
    chunk("IDAT",deflateSync(rows)),chunk("IEND",Buffer.alloc(0))]);
}

