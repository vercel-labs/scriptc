// A guarded access to the Buffer constructor's brand check IS the brand
// check: the standard library's Buffer global is never nullish, so the `?.`
// step folds away and the call lowers exactly as the direct `Buffer.isBuffer`
// does, predicate narrowing included (#5461). Node is the oracle.
const buf = Buffer.from("abc");
const view = new Uint8Array([1, 2, 3]);
const record = { length: 0 };

function guarded(value: any): boolean {
  return globalThis.Buffer?.isBuffer(value) ?? false;
}
console.log(
  guarded(buf),
  guarded(view),
  guarded(null),
  guarded(undefined),
  guarded(record),
  guarded("abc"),
  guarded(0),
);

// The naked global spelling, and a guard on the global object itself.
console.log(Buffer?.isBuffer(buf), Buffer?.isBuffer(view), Buffer?.isBuffer(null));
console.log(globalThis?.Buffer?.isBuffer(buf), globalThis?.Buffer?.isBuffer(view));

// A Buffer that reached the program as a checked-dynamic value.
const parsed: any = JSON.parse('{"length":3}');
console.log(globalThis.Buffer?.isBuffer(parsed), globalThis.Buffer?.isBuffer(Buffer.from([7])));

// The guarded call is a type predicate: the true arm keeps Buffer, the false
// arm narrows the union to its other arm.
function describe(value: Buffer | Uint8Array): string {
  return globalThis.Buffer?.isBuffer(value)
    ? `buffer:${value.toString("utf8")}`
    : `view:${value.length}`;
}
console.log(describe(buf), describe(view));

// The argument still evaluates once, in order, whatever the holder is.
let evals = 0;
const arg = (): Uint8Array => {
  evals += 1;
  return view;
};
console.log(globalThis.Buffer?.isBuffer(arg()), Buffer?.isBuffer(arg()), evals);

// A chain that continues past the guarded call reads its result.
console.log(globalThis.Buffer?.isBuffer(buf) === true, Buffer?.isBuffer(view) || evals === 2);
