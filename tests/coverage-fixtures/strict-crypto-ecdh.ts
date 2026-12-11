// The typed ECDH methods: every call lowers to the handle's own method
// through a fixed-name typed entry, so none of these functions takes the
// dynamic tier. `--strict` must find no SC6107 here.
import { createECDH } from "node:crypto";

export function generate() {
  return createECDH("prime256v1").generateKeys().toString("base64url");
}

export function publicKey(k: Buffer) {
  const e = createECDH("prime256v1");
  e.setPrivateKey(k);
  return e.getPublicKey("hex", "compressed");
}

export function secret(k: Buffer, publicBytes: Buffer) {
  const e = createECDH("prime256v1");
  e.setPrivateKey(k);
  return e.computeSecret(publicBytes, undefined, "hex");
}

export function privateKey(k: Buffer) {
  const e = createECDH("prime256v1");
  e.setPrivateKey(k);
  return e.getPrivateKey("hex");
}

async function main() {
  const key = Buffer.alloc(32);
  generate();
  publicKey(key);
  secret(key, Buffer.alloc(65));
  privateKey(key);
}
main();
