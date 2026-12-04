// A JavaScript default import of node:crypto names the module object, so
// its webcrypto reads lower natively, as do the createRequire form.
import crypto from "node:crypto";
import { createRequire } from "node:module";

const d = await crypto.webcrypto.subtle.digest("SHA-256", new Uint8Array([1]));
console.log("default digest", d.byteLength);

const require = createRequire(import.meta.url);
const cjs = require("node:crypto");
const e = await cjs.webcrypto.subtle.digest("SHA-256", new Uint8Array([2]));
console.log("createRequire digest", e.byteLength);
