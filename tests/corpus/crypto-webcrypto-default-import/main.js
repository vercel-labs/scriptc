// A .js default import program in a module package.
import crypto from "node:crypto";

const d = await crypto.webcrypto.subtle.digest("SHA-256", new Uint8Array([2]));
console.log("js default digest", d.byteLength);
