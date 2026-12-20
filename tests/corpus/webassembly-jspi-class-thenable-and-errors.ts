// Class-instance thenables returned by a WebAssembly.Suspending import and
// untyped reads of WebAssembly error names (SuspendError, CompileError,
// LinkError, RuntimeError). Uses the tests/wasm-spec/corpus/jspi-basic.wat
// module bytes.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAX8Bf2AAAX8CLgQCanMFZmV0Y2gAAAJqcwVwbGFpbgAAAmpzBXZhbHVlAAECanMGcmVqZWN0AAEDBgUAAAABAQcuBQNydW4ABAVpbm5lcgAFBXZpYUpzAAYIdmlhVmFsdWUABwl2aWFSZWplY3QACAojBQkAIAAQAEEBagsGACAAEAALBgAgABABCwQAEAILBAAQAws=",
  "base64",
);

const log: string[] = [];

class DelayedNumber {
  private readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
  then(resolve: (value: number) => void): void {
    log.push("class-then");
    resolve(this.value);
  }
}

class RejectingThenable {
  then(_resolve: (value: number) => void, reject: (reason: Error) => void): void {
    reject(new Error("class-reject"));
  }
}

class ThrowingThenable {
  then(): void {
    throw new Error("class-throw");
  }
}

function makeInstance(fetchFn: () => unknown): WebAssembly.Instance {
  const imports = {
    js: {
      fetch: new WebAssembly.Suspending(fetchFn),
      plain: (value: number): number => value,
      value: new WebAssembly.Suspending((): number => 7),
      reject: new WebAssembly.Suspending((): Promise<number> => Promise.reject(new Error("no"))),
    },
  } as unknown as WebAssembly.Imports;
  return new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), imports);
}

type WasmCall = (value: number) => number;

// 1. Class-instance thenable with a `then` method.
const inst = makeInstance(() => new DelayedNumber(37));
const run = WebAssembly.promising(inst.exports.run as WasmCall) as (v: number) => Promise<number>;
const pending = run(5);
console.log("sync", log.join(","));
console.log("class-resolved", await pending, log.join(","));

// 2. Class-instance thenable that rejects.
const rejInst = makeInstance(() => new RejectingThenable());
const rejRun = WebAssembly.promising(rejInst.exports.run as WasmCall) as (
  v: number,
) => Promise<number>;
try {
  await rejRun(1);
} catch (err: any) {
  console.log("class-rejected", err.name, err.message);
}

// 3. Class-instance thenable whose `then` throws.
const thrInst = makeInstance(() => new ThrowingThenable());
const thrRun = WebAssembly.promising(thrInst.exports.run as WasmCall) as (
  v: number,
) => Promise<number>;
try {
  await thrRun(1);
} catch (err: any) {
  console.log("class-thrown", err.name, err.message);
}

// 4. Untyped reads of WebAssembly error `.name` (and Object.hasOwn / toString).
const errors: any[] = [
  new WebAssembly.SuspendError("s"),
  new WebAssembly.CompileError("c"),
  new WebAssembly.LinkError("l"),
  new WebAssembly.RuntimeError("r"),
];
for (const err of errors) {
  console.log(
    "constructed",
    err.name,
    err.message,
    Object.hasOwn(err, "name"),
    err instanceof Error,
    String(err),
  );
}

// 5. Thrown SuspendError caught as untyped `any`.
try {
  (inst.exports.run as WasmCall)(5);
} catch (err: any) {
  console.log(
    "thrown-suspend",
    err.name,
    Object.hasOwn(err, "name"),
    err instanceof WebAssembly.SuspendError,
    err instanceof Error,
  );
}
