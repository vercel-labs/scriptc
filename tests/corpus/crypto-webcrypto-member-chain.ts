// A let binding of the module takes the WebCrypto fast path for the binding
// itself and for the module's own webcrypto member. A computed key or a
// deeper member chain is not the module's object and stays an ordinary
// read, which the diagnostics corpus pins.
import * as crypto from "node:crypto";

async function moduleChain(): Promise<void> {
  let m = crypto;
  const d = await m.webcrypto.subtle.digest("SHA-256", new Uint8Array([1]));
  console.log("module chain digest", d.byteLength);
}

async function bindingItself(): Promise<void> {
  const w = crypto.webcrypto;
  let m = w;
  const d = await m.subtle.digest("SHA-256", new Uint8Array([2]));
  console.log("binding digest", d.byteLength);
}

async function callbackChain(): Promise<void> {
  await new Promise<void>((resolve) => {
    let m = crypto;
    const cb = (): void => {
      m.webcrypto.subtle.digest("SHA-256", new Uint8Array([3])).then((d) => {
        console.log("callback digest", d.byteLength);
        resolve();
      });
    };
    setTimeout(cb, 1);
  });
}

async function main(): Promise<void> {
  await moduleChain();
  await bindingItself();
  await callbackChain();
}

void main();
