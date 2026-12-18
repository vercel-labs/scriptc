// @exit: 0
// A top-level-await module whose synchronous import graph exhausts the stack
// inside translated wasm, in a program that uses node:test subtests, so the
// module body keeps a fiber (with the process stack budget, not an ordinary
// fiber's). Node throws RangeError; the compiled binary must trap on the
// fiber mapping's lowest page the same way instead of running past it.
import { test } from "node:test";

// (func (export "rec") (param i32) (result i32) recursion; see the generator
// in tests/corpus/webassembly-jsapi.mjs for the inline-bytes convention.)
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwMCAQAHBwEDcmVjAAAKFwEVACAARQR/QQAFIABBAWsQAEEBagsL",
  "base64",
);
const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes));
const rec = instance.exports.rec as (n: number) => number;

let outcome: string;
if (process.platform === "win32") {
  // Windows executables do not check the stack (documented): deep recursion
  // in translated wasm there ends the process instead of throwing. The guard
  // page this fixture pins is the POSIX one, so the Windows lane stays
  // shallow and both lanes agree on the returned value.
  outcome = `returned ${rec(10)}`;
} else {
  try {
    outcome = `returned ${rec(2_000_000)}`;
  } catch (error) {
    const e = error as Error;
    outcome = `${e.name}: ${e.message}`;
  }
}
await Promise.resolve();

test("wasm stack exhaustion on the module fiber", async (t) => {
  await t.test("the initializer trapped with Node's RangeError", () => {
    const expected =
      process.platform === "win32" ? "returned 10" : "RangeError: Maximum call stack size exceeded";
    if (outcome !== expected) throw new Error(outcome);
  });
});
