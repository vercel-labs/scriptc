// A Cipher has no setAuthTag and a Decipher no getAuthTag: the typed
// lowering throws V8's "X is not a function" after the receiver and
// arguments evaluate. The valid direction stays on the typed native entry.
// None of these functions takes the dynamic tier.
import { createCipheriv, createDecipheriv } from "node:crypto";

export function cipherTag(key) {
  const cipher = createCipheriv("aes-128-gcm", key, Buffer.alloc(12));
  try {
    return cipher.setAuthTag(Buffer.alloc(16));
  } catch {
    return null;
  }
}

export function decipherTag(key) {
  const decipher = createDecipheriv("aes-128-gcm", key, Buffer.alloc(12));
  try {
    return decipher.getAuthTag();
  } catch {
    return null;
  }
}

export function validDirections(key) {
  const cipher = createCipheriv("aes-128-gcm", key, Buffer.alloc(12));
  const tag = cipher.final("hex");
  const decipher = createDecipheriv("aes-128-gcm", key, Buffer.alloc(12));
  decipher.setAuthTag(Buffer.alloc(16));
  return tag;
}

async function main() {
  const key = Buffer.alloc(16);
  cipherTag(key);
  decipherTag(key);
  validDirections(key);
}
main();
