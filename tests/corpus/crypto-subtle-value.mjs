import * as crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const c = require("node:crypto");

async function main() {
  const ns = crypto.subtle;
  console.log("namespace typeof", typeof ns);
  console.log("namespace identity", ns === crypto.webcrypto.subtle);
  const req = c.subtle;
  console.log("require typeof", typeof req);
  console.log("require identity", req === ns);
  const m = crypto;
  const viaModule = m.subtle;
  console.log("module value typeof", typeof viaModule);
  console.log("module value identity", viaModule === ns);
  const g = globalThis.crypto.subtle;
  console.log("global typeof", typeof g);
  console.log("global identity", g === ns);
  const { subtle } = crypto;
  console.log("destructured identity", subtle === ns);
  const d1 = await ns.digest("SHA-256", new Uint8Array([1]));
  const d2 = await req.digest("SHA-256", new Uint8Array([2]));
  const d3 = await viaModule.digest("SHA-256", new Uint8Array([3]));
  console.log("digests", d1.byteLength, d2.byteLength, d3.byteLength);
  // Direct expression spellings: the module member read where no binding
  // names it first, in an object literal, an array literal, a call
  // argument and a comparison operand.
  const literal = { s: crypto.subtle };
  console.log("object literal", typeof literal.s);
  const listed = [crypto.subtle];
  console.log("array literal", typeof listed[0]);
  const id = (x) => x;
  console.log("call argument", typeof id(crypto.subtle));
  console.log("comparison", crypto.subtle === ns);
  console.log("global literal", typeof { s: globalThis.crypto.subtle }.s);
  console.log("require literal", typeof { s: c.subtle }.s, typeof id(c.subtle));
  const story = { s: ns };
  const arr = [req];
  const pass = (s) => s === ns;
  console.log("storage identity", story.s === ns, arr[0] === ns, pass(viaModule));
  console.log("keys include subtle", Object.keys(crypto).includes("subtle"), Object.keys(c).includes("subtle"));
}

await main();
