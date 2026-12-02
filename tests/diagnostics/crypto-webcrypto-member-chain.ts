// A let binding of the module is a fast path only for the binding itself and
// the module's own webcrypto member: a computed key or a deeper member chain
// over it is not the module's object, so those receivers are refused rather
// than dispatched to the native surface without reading the members.
import * as crypto from "node:crypto";

let keyCalls = 0;
function keyName(): string {
  keyCalls++;
  return "webcrypto";
}

async function computedKey(): Promise<void> {
  let m: any = crypto;
  const d = await m[keyName()].subtle.digest("SHA-256", new Uint8Array([1]));
  console.log("computed key digest", d.byteLength, "key calls", keyCalls);
}

async function intermediateMember(): Promise<void> {
  let m: any = crypto;
  try {
    await m.a.b.subtle.digest("SHA-256", new Uint8Array([2]));
    console.log("intermediate ok");
  } catch (e) {
    console.log("intermediate threw", (e as Error).constructor.name, (e as Error).message);
  }
}

void computedKey();
void intermediateMember();
