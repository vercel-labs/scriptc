// A WebCrypto alias whose initializer names a member of a call's result
// evaluates that call where it is written: its side effects and exceptions
// are Node's, and the alias plumbing that follows emits no code.
import * as crypto from "node:crypto";

let calls = 0;
/** @type {() => typeof import("node:crypto")} */
function counted() {
  calls++;
  return crypto;
}
/** @type {() => typeof import("node:crypto")} */
function deny() {
  calls++;
  throw new Error("denied");
}

async function main() {
  try {
    const denied = deny().subtle;
    console.log("deny did not run", denied === undefined);
  } catch (e) {
    console.log("alias threw", e.message);
  }
  console.log("calls after deny", calls);
  const countedAlias = counted().subtle;
  console.log("calls after counted", calls);
  const direct = crypto.webcrypto.subtle;
  const d = await direct.digest("SHA-256", new Uint8Array([1]));
  console.log("direct digest", d.byteLength);
}

await main();
