// TypedArray.from(source, mapFn) reads its source the way Array.from does,
// and its single-argument form already accepts both kinds of source: any
// iterable (a Set, a Map, a generator) and any array-like object with a
// `length`, which is the `{ length: n }` table-building idiom libraries run
// at module scope. The mapper form reads both the same way. It calls the
// mapper once per collected element with the element and its index, converts
// each result with ToNumber, wraps it to the target element kind, and lets a
// mapper that throws propagate out of the call.

const table = Uint8Array.from({ length: 6 }, (_, index) => index * 60);
console.log("record u8", table.length, table[0], table[3], table[5]);

const fractions = Float64Array.from({ length: 3 }, (_, index) => index / 4);
console.log("record f64", fractions.length, fractions[1], fractions[2]);

const negatives = Int16Array.from({ length: 4 }, (_, index) => -index * 3);
console.log("record i16", negatives.length, negatives[0], negatives[3]);

const empty = Uint8Array.from({ length: 0 }, () => 1);
console.log("record empty", empty.length);

const fromSet = Uint8Array.from(new Set([1, 2, 3]), (value) => value * 2);
console.log("set", fromSet.length, fromSet[0], fromSet[2]);

const fromMap = Uint8Array.from(new Map([[7, "a"], [9, "b"]]), (entry) => entry[0]);
console.log("map", fromMap.length, fromMap[0], fromMap[1]);

function* counted(): Generator<number> {
  yield 1;
  yield 2;
  yield 3;
}
const fromGenerator = Uint8Array.from(counted(), (value) => value + 1);
console.log("generator", fromGenerator.length, fromGenerator[0], fromGenerator[2]);

const scaledByThis = Uint8Array.from(
  { length: 3 },
  function (this: { scale: number }, _value: unknown, index: number) {
    return index * this.scale;
  },
  { scale: 2 },
);
console.log("this arg", scaledByThis.length, scaledByThis[1], scaledByThis[2]);

const dynamicSource: any = { length: 3, 0: 5, 1: 6, 2: 7 };
const fromDynamic = Uint8Array.from(dynamicSource, (value: number) => value * 2);
console.log("dynamic", fromDynamic.length, fromDynamic[0], fromDynamic[2]);

const strings = Uint8Array.from({ length: 3 }, (_, index) => String(index * 3) as any);
console.log("to number", strings.length, strings[0], strings[2]);

const notNumbers = Float64Array.from({ length: 2 }, () => "x" as any);
console.log("nan", notNumbers.length, notNumbers[0]);

try {
  Uint8Array.from({ length: 2 }, () => {
    throw new Error("mapper failed");
  });
} catch (error) {
  console.log("threw", (error as Error).message);
}

// An array-like's elements are read inside the loop, after `length` is read
// once: a mapper that writes a later element has it read at its own turn, and
// one that throws at index 0 has read only index 0.
const mutableSource: any = { length: 2, 0: 1, 1: 2 };
const mutated = Uint8Array.from(mutableSource, (value: number, index: number) => {
  if (index === 0) mutableSource[1] = 99;
  return value;
});
console.log("mutated later element", mutated.length, mutated[0], mutated[1]);

const reads: string[] = [];
const witnessed: any = {
  length: 3,
  get 0() {
    reads.push("get0");
    return 10;
  },
  get 1() {
    reads.push("get1");
    return 20;
  },
};
try {
  Uint8Array.from(witnessed, (value: number, index: number) => {
    reads.push("map" + index);
    throw new Error("stop at " + index);
  });
} catch (error) {
  console.log("early throw", (error as Error).message, reads.join(","));
}

// A real iterable is collected completely BEFORE the mapper runs, so the
// same write is too late to reach the copy.
const collectedList = [1, 2];
const fromCollectedList = Uint8Array.from(collectedList, (value: number, index: number) => {
  if (index === 0) collectedList[1] = 99;
  return value;
});
console.log(
  "iterable collected",
  fromCollectedList.length,
  fromCollectedList[0],
  fromCollectedList[1],
  collectedList[1],
);

// GetMethod(source, @@iterator) must run only once: a stateful getter that
// fails on a second read still succeeds.
let iterGetterCalls = 0;
const statefulIterable: any = {
  get [Symbol.iterator]() {
    iterGetterCalls++;
    if (iterGetterCalls > 1) throw new Error("Symbol.iterator read twice");
    return function* () {
      yield 4;
      yield 7;
    };
  },
};
const fromStateful = Uint8Array.from(statefulIterable, (v: number, i: number) => v + i);
console.log("stateful iterator", iterGetterCalls, fromStateful.length, fromStateful[0], fromStateful[1]);

// Class-defined [Symbol.iterator]() dispatches through class dynamic dispatch
// when passed through an untyped value.
class BoxIterable {
  private values: number[];
  constructor(values: number[]) {
    this.values = values;
  }
  *[Symbol.iterator]() {
    for (const v of this.values) yield v;
  }
}
const classSource: any = new BoxIterable([10, 20, 30]);
const fromClass = Uint8Array.from(classSource, (v: number, i: number) => v + i);
console.log("class iterable", fromClass.length, fromClass[0], fromClass[1], fromClass[2]);

// Array-like sources whose ToLength exceeds an allocatable typed array throw a
// catchable RangeError before the mapper runs.
for (const badLen of [Infinity, Number.MAX_SAFE_INTEGER]) {
  let mapped = 0;
  try {
    Uint8Array.from({ length: badLen } as any, () => {
      mapped++;
      return 1;
    });
    console.log("huge length unexpectedly succeeded", badLen);
  } catch (e: any) {
    console.log("huge length", badLen, e instanceof RangeError, mapped);
  }
}
