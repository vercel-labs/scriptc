// WebAssembly.Suspending and WebAssembly.promising: an import marked with
// Suspending suspends the calling wasm stack on the promise its function
// returns (or on the one microtask turn an await of a plain value takes),
// and the function promising wrapped answers a promise that settles with
// the export's result or rejects with the import's rejection. A Suspending
// import called outside promising, and one called with a JavaScript frame
// between it and the promising entry, both throw WebAssembly.SuspendError.
// The module text is tests/wasm-spec/corpus/jspi-basic.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAX8Bf2AAAX8CLgQCanMFZmV0Y2gAAAJqcwVwbGFpbgAAAmpzBXZhbHVlAAECanMGcmVqZWN0AAEDBgUAAAABAQcuBQNydW4ABAVpbm5lcgAFBXZpYUpzAAYIdmlhVmFsdWUABwl2aWFSZWplY3QACAojBQkAIAAQAEEBagsGACAAEAALBgAgABABCwQAEAILBAAQAws=",
  "base64",
);

const seen: string[] = [];

let inner = (value: number): number => value;

const imports = {
  js: {
    fetch: new WebAssembly.Suspending((value: number): Promise<number> => {
      seen.push(`fetch ${value}`);
      return Promise.resolve(value * 2);
    }),
    plain: (value: number): number => {
      seen.push(`plain ${value}`);
      return inner(value);
    },
    value: new WebAssembly.Suspending((): number => 7),
    reject: new WebAssembly.Suspending((): Promise<number> =>
      Promise.reject(new Error("no")),
    ),
  },
} as unknown as WebAssembly.Imports;

const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), imports);
inner = instance.exports.inner as (value: number) => number;

type WasmCall = (value: number) => number;
const run = WebAssembly.promising(instance.exports.run as WasmCall) as (
  value: number,
) => Promise<number>;
const viaJs = WebAssembly.promising(instance.exports.viaJs as WasmCall) as (
  value: number,
) => Promise<number>;
const viaValue = WebAssembly.promising(instance.exports.viaValue as () => number) as () => Promise<number>;
const viaReject = WebAssembly.promising(instance.exports.viaReject as () => number) as () => Promise<number>;

console.log("before");
const pending = run(20);
// The export runs synchronously up to the suspending import.
console.log(pending instanceof Promise, seen.join(","));
console.log("after", await pending);

// A suspending import may answer a plain value; the call still suspends.
console.log("value", await viaValue());

try {
  await viaReject();
} catch (e) {
  const error = e as Error;
  console.log("reject", error.name, error.message);
}

try {
  (instance.exports.run as WasmCall)(1);
} catch (e) {
  const error = e as Error;
  console.log("direct:", error.name, error.message, e instanceof WebAssembly.SuspendError);
}

try {
  const via = viaJs(2);
  console.log("viaJs promise", via instanceof Promise);
  await via;
  console.log("viaJs ok");
} catch (e) {
  const error = e as Error;
  console.log("viaJs:", error.name, error.message, e instanceof WebAssembly.SuspendError);
}

// WebAssembly.promising as a value: the namespace holds one function, and
// calling it through the stored value promises an export too.
const promising = WebAssembly.promising;
const againRun = promising(instance.exports.run as WasmCall) as (
  value: number,
) => Promise<number>;
console.log("value", await againRun(2), WebAssembly.promising === promising);

// Each promising call is a fresh function named after its export, with the
// export's parameter count.
const again = WebAssembly.promising(instance.exports.run as WasmCall) as WasmCall;
console.log(
  "name",
  JSON.stringify(run.name),
  run.length,
  (run as unknown) === (again as unknown),
);

// A suspending import's callback runs before the stack checks: an exception
// it throws wins over the SuspendError a suspension would raise, both outside
// promising and across a JavaScript frame.
{
  const seen: string[] = [];
  const thrown = new WebAssembly.Suspending((): number => {
    seen.push("fetch");
    throw new RangeError("boom");
  });
  const direct = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
    js: { fetch: thrown, plain: (v: number): number => v, value: () => 1, reject: () => 1 },
  } as unknown as WebAssembly.Imports);
  try {
    (direct.exports.run as WasmCall)(1);
  } catch (e) {
    const error = e as Error;
    console.log(
      "throw direct:",
      error.name,
      error.message,
      seen.join(","),
      e instanceof WebAssembly.SuspendError,
    );
  }
}
{
  const seen: string[] = [];
  const thrown = new WebAssembly.Suspending((): number => {
    seen.push("fetch");
    throw new RangeError("boom2");
  });
  let nested!: WebAssembly.Instance;
  nested = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
    js: {
      fetch: thrown,
      plain: (v: number): number => {
        seen.push("plain");
        return (nested.exports.inner as WasmCall)(v);
      },
      value: () => 1,
      reject: () => 1,
    },
  } as unknown as WebAssembly.Imports);
  const via = WebAssembly.promising(nested.exports.viaJs as WasmCall) as (
    value: number,
  ) => Promise<number>;
  try {
    await via(1);
  } catch (e) {
    const error = e as Error;
    console.log(
      "throw frames:",
      error.name,
      error.message,
      seen.join(","),
      e instanceof WebAssembly.SuspendError,
    );
  }
}

// A suspending callback that synchronously re-enters Wasm cannot suspend
// through its own JavaScript frame: the re-entered import throws
// SuspendError for JS frames, and that is what the outer call reports.
{
  const seen: string[] = [];
  let self!: WebAssembly.Instance;
  const reenter = new WebAssembly.Suspending((v: number): Promise<number> => {
    seen.push(`fetch ${v}`);
    if (v === 5) return Promise.resolve(50);
    const inner = (self.exports.run as WasmCall)(5);
    seen.push(`reentered ${inner}`);
    return Promise.resolve(inner);
  });
  self = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), {
    js: { fetch: reenter, plain: (v: number): number => v, value: () => 1, reject: () => 1 },
  } as unknown as WebAssembly.Imports);
  const runSelf = WebAssembly.promising(self.exports.run as WasmCall) as (
    value: number,
  ) => Promise<number>;
  try {
    console.log("reenter", await runSelf(1));
  } catch (e) {
    const error = e as Error;
    console.log("reenter:", error.name, error.message, seen.join(","));
  }
}

// Arguments are converted synchronously at the promised call: a conversion
// error throws there, as V8 does, instead of rejecting the returned promise.
{
  const boom = {
    valueOf(): number {
      throw new RangeError("boom-arg");
    },
  };
  const call = run as unknown as (value: unknown) => Promise<number>;
  const cases: Array<[string, unknown]> = [
    ["symbol", Symbol("s")],
    ["valueOf", boom],
    ["bigint", 5n],
  ];
  for (const [label, value] of cases) {
    try {
      call(value);
      console.log("arg", label, "returned");
    } catch (e) {
      const error = e as Error;
      console.log("arg", label, "threw", error.name, error.message);
    }
  }
}

// The constructors' class strings and argument errors.
const suspending = new WebAssembly.Suspending(() => 1);
console.log(String(suspending), suspending instanceof WebAssembly.Suspending);
const straight = new WebAssembly.SuspendError("boom");
console.log(String(straight), straight instanceof Error);

try {
  (WebAssembly.Suspending as unknown as () => unknown)();
} catch (e) {
  const error = e as Error;
  console.log("suspending without new:", error.name, error.message);
}
try {
  new WebAssembly.Suspending(1 as unknown as Function);
} catch (e) {
  const error = e as Error;
  console.log("suspending bad argument:", error.name, error.message);
}
try {
  WebAssembly.promising(() => 1);
} catch (e) {
  const error = e as Error;
  console.log("promising a function:", error.name, error.message);
}
try {
  new (WebAssembly.promising as unknown as new (fn: Function) => unknown)(
    instance.exports.run as WasmCall,
  );
} catch (e) {
  const error = e as Error;
  console.log("new promising:", error.name, error.message);
}
try {
  (WebAssembly.promising as () => unknown)();
} catch (e) {
  const error = e as Error;
  console.log("promising without an argument:", error.name, error.message);
}
