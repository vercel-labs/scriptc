function readAtAny(view: Uint8Array, index: any): number | undefined {
  return view.at(index);
}

function readUnion(view: Uint8Array | Uint16Array, index: number): number | undefined {
  return view.at(index);
}

function readBufferOrWide(view: Buffer | Uint16Array, index: number): number | undefined {
  return view.at(index);
}

let receiverCalls = 0;
function makeBuffer(): Buffer {
  receiverCalls++;
  return Buffer.from([10, 20, 30]);
}

let indexCalls = 0;
function nextIndex(value: number): number {
  indexCalls++;
  return value;
}

// Issue #5751 reproduction
const bytes = Buffer.from("a\n");
console.log("issue-5751:", bytes.at(-1));
console.log("buf-pos:", bytes.at(0), bytes.at(1));
console.log("buf-neg:", bytes.at(-2));
console.log("buf-oob:", bytes.at(2), bytes.at(-3), bytes.at(100), bytes.at(-100));
console.log("buf-special:", bytes.at(NaN), bytes.at(-0), bytes.at(0.9), bytes.at(-0.9), bytes.at(1.9), bytes.at(-1.9));
console.log("buf-inf:", bytes.at(Infinity), bytes.at(-Infinity));

const emptyBuf = Buffer.alloc(0);
console.log("empty-buf:", emptyBuf.at(0), emptyBuf.at(-1), emptyBuf.at(NaN));

const subBuf = Buffer.from([5, 6, 7, 8, 9]).subarray(1, 4);
console.log("subarray-buf:", subBuf.at(0), subBuf.at(-1), subBuf.at(3), subBuf.at(-4));

// Optional chaining, nullish coalescing, non-null assertion
function maybeBuffer(present: boolean): Buffer | undefined {
  return present ? Buffer.from("xyz") : undefined;
}
console.log("opt-chain:", maybeBuffer(true)?.at(-1), maybeBuffer(false)?.at(-1));
console.log("coalesce:", bytes.at(-1) ?? -1, bytes.at(9) ?? -1, bytes.at(0)!);

// Single evaluation of receiver and index
const single = makeBuffer().at(nextIndex(-1));
console.log("single-eval:", single, receiverCalls, indexCalls);

// Uint8Array and other numeric TypedArrays
const u8 = new Uint8Array([10, 20, 30, 40]);
console.log("u8:", u8.at(0), u8.at(2), u8.at(-1), u8.at(-4), u8.at(4), u8.at(-5));
const emptyU8 = new Uint8Array(0);
console.log("empty-u8:", emptyU8.at(0), emptyU8.at(-1));

// Dynamic / coerced index conversion and valueOf ordering
const mutable = new Uint8Array([1, 2, 3]);
const shifting = {
  valueOf(): number {
    mutable[0] = 9;
    return 0;
  },
};
console.log("valueof:", readAtAny(mutable, shifting), mutable[0]);
console.log("coerced:", readAtAny(u8, undefined), readAtAny(u8, null), readAtAny(u8, true), readAtAny(u8, "-1"), readAtAny(u8, "1.8"));

// All other numeric element kinds (including Float64 NaN vs out-of-range undefined)
const i8 = new Int8Array([-128, 0, 127]);
const u8c = new Uint8ClampedArray([0, 128, 255]);
const i16 = new Int16Array([-32768, 42, 32767]);
const u16 = new Uint16Array([0, 500, 65535]);
const i32 = new Int32Array([-100000, 7, 100000]);
const u32 = new Uint32Array([0, 123456, 4294967295]);
const f16 = new Float16Array([0.5, -2.5, 4]);
const f32 = new Float32Array([1.5, -3.25]);
const f64 = new Float64Array([NaN, 3.14159, -Infinity]);
console.log("i8:", i8.at(0), i8.at(-1), i8.at(3));
console.log("u8c:", u8c.at(1), u8c.at(-1), u8c.at(-4));
console.log("i16:", i16.at(0), i16.at(-1), i16.at(9));
console.log("u16:", u16.at(1), u16.at(-1), u16.at(3));
console.log("i32:", i32.at(0), i32.at(-1), i32.at(-4));
console.log("u32:", u32.at(1), u32.at(-1), u32.at(3));
console.log("f16:", f16.at(0), f16.at(-2), f16.at(3));
console.log("f32:", f32.at(0), f32.at(-1), f32.at(2));
const nanElem = f64.at(0);
const oobElem = f64.at(3);
console.log("f64-nan-vs-undef:", typeof nanElem, Number.isNaN(nanElem), typeof oobElem, oobElem === undefined, f64.at(-1));

// Unions of typed arrays
console.log("union-ta:", readUnion(u8, -1), readUnion(u16, -1), readUnion(u8, 9), readUnion(u16, -9));
console.log("union-buf:", readBufferOrWide(bytes, -1), readBufferOrWide(u16, -1), readBufferOrWide(bytes, 9));

// Loop indices
const collected: number[] = [];
for (let idx = -u8.length; idx < u8.length; idx++) {
  const value = u8.at(idx);
  if (value !== undefined) collected.push(value);
}
console.log("loop:", collected.join(","));
