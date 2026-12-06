// update()/final() answer their Node output type from the encoding
// argument: no encoding is a Buffer, a literal encoding is a string, and an
// `any` encoding keeps the checked value the use site converts. None of
// these functions takes the dynamic tier.
import { createCipheriv } from "node:crypto";

export function noEncoding(key: Buffer) {
  const cipher = createCipheriv("aes-128-ctr", key, Buffer.alloc(16));
  return Buffer.concat([cipher.update("abc", "utf8"), cipher.final()]);
}

export function literalEncoding(key: Buffer) {
  const cipher = createCipheriv("aes-128-ctr", key, Buffer.alloc(16));
  return cipher.update("abc", "utf8", "hex") + cipher.final("hex");
}

export function anyEncoding(key: Buffer, encoding: any) {
  const cipher = createCipheriv("aes-128-ctr", key, Buffer.alloc(16));
  const updated: any = cipher.update("abc", "utf8", encoding);
  return Buffer.concat([updated, cipher.final(encoding)]);
}

async function main() {
  const key = Buffer.alloc(16);
  noEncoding(key);
  literalEncoding(key);
  anyEncoding(key, "buffer");
}
main();
