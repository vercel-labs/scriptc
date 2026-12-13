import { debounce, deprecate, inherits, throttle } from "node:util";

process.noDeprecation = true;

console.log("lengths", inherits.length, deprecate.length, debounce.length, throttle.length);

class Base {
  hello(): string {
    return "base";
  }
}
const Fn: any = function () {};
inherits(Fn, Base);
const inst = new Fn();
console.log(
  "inherits",
  inst instanceof Base,
  Object.getPrototypeOf(Fn.prototype) === Base.prototype,
  Fn.super_ === Base,
  typeof Fn.prototype.hello,
);

const plain = (a: number, b: number): number => a + b;
const wrapped = deprecate(plain, "deprecated add", "DEP0001");
console.log(
  "deprecate",
  wrapped(2, 3),
  wrapped.length,
  wrapped.name,
  Object.getPrototypeOf(wrapped) === Object.getPrototypeOf(plain),
  wrapped.prototype === plain.prototype,
);

const d = debounce((x: number): number => x, 10);
console.log(
  "debounce members",
  typeof d.cancel,
  typeof d.flush,
  typeof d.ref,
  typeof d.unref,
  typeof d.pendingCount,
  d.pendingCount,
  d.pending,
);
console.log("debounce chain", d.ref() === d, d.unref() === d);

const t = throttle((x: number): number => x, 1, 10);
console.log("throttle members", typeof t.hasImmediateCapacity, typeof t.ref, typeof t.unref, t.pendingCount);
console.log("throttle chain", t.ref() === t, t.unref() === t);

for (const [label, value] of [
  ["string", "x"],
  ["object", {}],
  ["null", null],
  ["duck missing method", { aborted: false }],
  ["duck aborted", { aborted: true }],
] as [string, any][]) {
  for (const [api, make] of [
    ["debounce", (signal: any) => debounce(() => {}, 5, { signal })],
    ["throttle", (signal: any) => throttle(() => {}, 1, 5, { signal })],
  ] as [string, (signal: any) => unknown][]) {
    try {
      make(value);
      console.log("signal", api, label, "accepted");
    } catch (e: any) {
      console.log("signal", api, label, e.name, e.code, e.message);
    }
  }
}

try {
  debounce(() => {}, 5, { signal: AbortSignal.abort() });
  console.log("signal aborted native accepted");
} catch (e: any) {
  console.log("signal aborted native", e.name, e.code, e.message);
}

let handler: any = null;
const duck: any = {
  aborted: false,
  addEventListener(event: string, fn: any) {
    console.log("duck listen", event, typeof fn);
    handler = fn;
  },
  removeEventListener(event: string) {
    console.log("duck unlisten", event);
  },
};
const ducked = debounce((value: number) => console.log("duck ran", value), 1000, { signal: duck });
ducked(1);
const pending = ducked.pending;
duck.aborted = true;
handler();
console.log("duck after abort", ducked.pendingCount, ducked.pending);
if (pending === null) {
  console.log("duck call resolved");
} else {
  try {
    await pending;
    console.log("duck call resolved");
  } catch (e: any) {
    console.log("duck call rejected", e.name, e.code, e.message);
  }
}
console.log("duck aborted read", duck.aborted);

let reads = 0;
let listened = 0;
let looked = 0;
const flipping = {
  get aborted(): boolean {
    reads += 1;
    return reads > 1;
  },
  get addEventListener() {
    looked += 1;
    return () => {
      listened += 1;
    };
  },
  removeEventListener() {},
};
const flipped = debounce(() => "flip ran", 1000, { signal: flipping as any });
console.log("flip reads", reads, listened, looked);
await null;
const flip = flipped();
console.log("flip", reads, listened, looked, await flip.catch((e: any) => e.name));

const once = throttle(() => "once ran", 1, 1000, {
  signal: {
    aborted: false,
    addEventListener(event: string, fn: any, options: any) {
      console.log("once listen", event, typeof fn, options?.once);
    },
    removeEventListener() {},
  } as any,
});
console.log("once built", typeof once);

const receiver: any = {
  aborted: false,
  addEventListener(event: string, fn: any) {
    console.log("receiver", event, typeof fn, this === receiver);
  },
  removeEventListener() {},
};
throttle(() => "receiver ran", 1, 1000, { signal: receiver });

let throwNow = false;
let failedReads = 0;
let failedCalls = 0;
const throwingSignal: any = {
  get aborted() {
    failedReads += 1;
    if (throwNow) throw new Error("boom");
    return false;
  },
  addEventListener() {},
  removeEventListener() {},
};

const failing = debounce(() => {
  failedCalls += 1;
  return "ran";
}, 1000, { signal: throwingSignal });
const failingCall = failing();
const failingSeen = failingCall.catch((e: any) => e.message);
throwNow = true;
try {
  failing.flush();
  console.log("flush returned");
} catch (e: any) {
  console.log("flush threw", e.message);
}
console.log("failing calls", failedCalls, "reads seen", failedReads > 0);
console.log("failing settled", await Promise.race([failingSeen, Promise.resolve("pending")]));
throwNow = false;

const syncThrow = debounce(() => {
  failedCalls += 1;
  return "ran";
}, 1000, { signal: throwingSignal });
let syncReads = failedReads;
throwNow = true;
try {
  syncThrow();
  console.log("call returned");
} catch (e: any) {
  console.log("call threw", e.message);
}
console.log("sync calls", failedCalls, "reads seen", failedReads - syncReads > 0);
