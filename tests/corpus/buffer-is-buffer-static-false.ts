// Buffer.isBuffer answers false statically only for values that are primitives —
// null, undefined, booleans, numbers, strings, symbols, bigints, and unions of
// nothing else — while still evaluating its argument for side effects (#4975).
// Every object-shaped value keeps its refusal: Node runs an `instanceof Buffer`,
// which any object passes once it is reprototyped onto a Buffer instance
// (tests/harness/buffer-is-buffer-fold-boundary.test.ts). A `void` operand
// keeps its refusal too, since its type only says the caller discards a result
// (tests/harness/buffer-is-buffer-void-refusal.test.ts).
import { Buffer } from "node:buffer";

const value = process.argv.length > 2 ? null : undefined;
console.log(Buffer.isBuffer(value));

let trace = "";
function nullish(): null | undefined {
  trace += "nullish;";
  return undefined;
}
console.log(Buffer.isBuffer(nullish()), trace);

function undefinedResult(): undefined {
  trace += "undefined;";
  return undefined;
}
console.log(Buffer.isBuffer(undefinedResult()), trace);

function scalar(flag: boolean): string | number {
  return flag ? "text" : 1;
}
console.log(Buffer.isBuffer(scalar(true)), Buffer.isBuffer(scalar(false)));

console.log(
  Buffer.isBuffer(null),
  Buffer.isBuffer(undefined),
  Buffer.isBuffer(true),
  Buffer.isBuffer(0),
  Buffer.isBuffer(""),
  Buffer.isBuffer(Symbol("scalar")),
  Buffer.isBuffer(0n),
);

// A union with a Buffer arm keeps narrowing at run time.
function maybe(flag: boolean): Buffer | undefined {
  return flag ? Buffer.from("x") : undefined;
}
console.log(Buffer.isBuffer(maybe(true)), Buffer.isBuffer(maybe(false)));
