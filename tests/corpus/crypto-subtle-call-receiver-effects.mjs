// A subtle method call over a receiver that is not a plain spelling
// evaluates that receiver exactly once before the native dispatch: a call,
// an awaited call, a member chain, a conditional and a comma expression
// all run, may throw, and count once, as in Node.
import * as crypto from "node:crypto";

let n = 0;
/** @type {() => typeof import("node:crypto")} */
function bad() {
  n++;
  throw new Error("receiver denied");
}
/** @type {() => typeof import("node:crypto")} */
function counted() {
  n++;
  return crypto;
}
/** @type {() => { m: typeof import("node:crypto") }} */
function factory() {
  n++;
  return { m: crypto };
}

const view = new Uint8Array([1]);
async function attempt(label, f) {
  try {
    const v = await f();
    console.log(label, "ok", v, "count", n);
  } catch (e) {
    console.log(label, "threw", e.message, "count", n);
  }
}

await attempt("call", () => bad().subtle.digest("SHA-256", view).then((d) => d.byteLength));
await attempt("awaited call", async () =>
  (await counted()).subtle.digest("SHA-256", view).then((d) => d.byteLength),
);
await attempt("member chain", () =>
  factory().m.subtle.digest("SHA-256", view).then((d) => d.byteLength),
);
const cond = true;
await attempt("conditional", () =>
  (cond ? crypto : crypto).subtle.digest("SHA-256", view).then((d) => d.byteLength),
);
await attempt("comma", () => (n++, crypto).subtle.digest("SHA-256", view).then((d) => d.byteLength));
console.log("final count", n);
