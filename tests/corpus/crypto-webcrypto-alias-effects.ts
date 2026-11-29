// A WebCrypto alias keeps its fast path, and a receiver that is not the
// module's own object still evaluates: a factory returning the module runs
// (and its throw reaches the caller) where Node runs it.
import * as crypto from "node:crypto";

let calls = 0;
function deny(): typeof crypto {
  calls += 1;
  throw new Error("denied " + calls);
}
function make(): typeof crypto {
  return crypto;
}

async function denyCase(): Promise<void> {
  try {
    const s = deny().webcrypto.subtle;
    const d = await s.digest("SHA-256", new Uint8Array([3]));
    console.log("deny no throw", d.byteLength);
  } catch (e) {
    console.log("deny threw", (e as Error).message);
  }
}

async function makeCase(): Promise<void> {
  const s = make().webcrypto.subtle;
  const d = await s.digest("SHA-256", new Uint8Array([1]));
  console.log("make digest", d.byteLength);
  const g = crypto.webcrypto.subtle;
  const d2 = await g.digest("SHA-256", new Uint8Array([2]));
  console.log("global digest", d2.byteLength);
}

void denyCase();
void makeCase();
console.log("calls", calls);

// A binding of the module keeps the fast path, and a receiver that is not
// the module's own object evaluates inline where the call sits.
async function moduleAlias(): Promise<void> {
  const m = crypto;
  const s = m.webcrypto.subtle;
  const d = await s.digest("SHA-256", new Uint8Array([4]));
  console.log("module alias digest", d.byteLength);
}

async function inlineReceivers(): Promise<void> {
  try {
    const d = await deny().webcrypto.subtle.digest("SHA-256", new Uint8Array([5]));
    console.log("inline deny no throw", d.byteLength);
  } catch (e) {
    console.log("inline deny threw", (e as Error).message);
  }
  const d = await make().webcrypto.subtle.digest("SHA-256", new Uint8Array([6]));
  console.log("inline make digest", d.byteLength);
}

void moduleAlias();
void inlineReceivers();

// A receiver that merely has a subtle member keeps its own method: it is
// not the builtin WebCrypto surface.
const appWrapper = {
  subtle: {
    sign(): string {
      return "user-sign";
    },
  },
};
function appWrapperOf() {
  return appWrapper;
}
function wrapperCase(): void {
  console.log("wrapper", appWrapperOf().subtle.sign());
}
wrapperCase();
