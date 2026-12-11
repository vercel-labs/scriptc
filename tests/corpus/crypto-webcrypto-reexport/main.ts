// `webcrypto` imported through a re-export is the module's own object, so
// its subtle methods lower natively.
import { webcrypto } from "./lib.js";

async function main(): Promise<void> {
  const s = webcrypto.subtle;
  const k = await s.generateKey({ name: "HMAC", hash: "SHA-256" }, true, ["sign", "verify"]);
  console.log("generateKey", k instanceof CryptoKey);
  const d = await s.digest("SHA-256", new Uint8Array([1]));
  console.log("digest", d.byteLength);
}

void main();
