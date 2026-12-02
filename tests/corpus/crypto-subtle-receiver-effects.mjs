// A factory typed as the crypto namespace must run where its result is
// used: the subtle value read evaluates the receiver exactly once.
import * as crypto from "node:crypto";

let calls = 0;
/** @type {() => typeof import("node:crypto")} */
function deny() {
  calls++;
  throw new Error("authorization denied");
}
/** @type {() => typeof import("node:crypto")} */
function counted() {
  calls++;
  return crypto;
}

async function main() {
  try {
    const o = { s: deny().subtle };
    console.log("object literal did not throw", typeof o.s);
  } catch (e) {
    console.log("object literal threw", e.message);
  }
  console.log("calls after deny", calls);
  const id = (x) => x;
  const d = await id(counted().subtle).digest("SHA-256", new Uint8Array([1]));
  console.log("argument calls", calls, d.byteLength);
}

await main();
