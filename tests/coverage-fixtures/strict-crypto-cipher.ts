// The typed Cipheriv/Decipheriv methods: every call lowers to the handle's
// own method through a fixed-name typed entry, so none of these functions
// takes the dynamic tier. `--strict` must find no SC6107 here.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function seal(k: Buffer, d: Buffer) {
  const c = createCipheriv("aes-256-gcm", k, randomBytes(12));
  c.setAAD(Buffer.from("aad"));
  c.setAutoPadding(true);
  return Buffer.concat([c.update(d), c.final(), c.getAuthTag()]);
}

export function open(k: Buffer, iv: Buffer, d: Buffer, tag: Buffer) {
  const c = createDecipheriv("aes-256-gcm", k, iv);
  c.setAAD(Buffer.from("aad"));
  c.setAuthTag(tag);
  return Buffer.concat([c.update(d), c.final()]);
}

export function hex(k: Buffer) {
  const c = createCipheriv("aes-256-cbc", k, Buffer.alloc(16));
  c.setAutoPadding(false);
  return c.final("hex");
}

async function main() {
  const key = Buffer.alloc(32);
  seal(key, Buffer.from("x"));
}
main();
