// `import { default as crypto } from "node:crypto"` binds the module object
// through a named default import; its webcrypto/subtle members keep the
// native lowering, exactly like the default-import spelling.
import { default as crypto } from "node:crypto";

const message = Buffer.from("default import");
console.log("identity", crypto.webcrypto === globalThis.crypto);
console.log(
  "digest",
  new Uint8Array(await crypto.webcrypto.subtle.digest("SHA-256", message)).byteLength,
);
console.log("subtle", new Uint8Array(await crypto.subtle.digest("SHA-1", message)).byteLength);
