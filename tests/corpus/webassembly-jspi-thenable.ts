// A suspending import may answer a thenable rather than a promise. Node adopts
// it the way `await` does: it calls `then` once, after the import returns, and
// resumes the wasm stack with the value the thenable settles with. A `then`
// that throws rejects the promising call. The module text is
// tests/wasm-spec/corpus/jspi-basic.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAX8Bf2AAAX8CLgQCanMFZmV0Y2gAAAJqcwVwbGFpbgAAAmpzBXZhbHVlAAECanMGcmVqZWN0AAEDBgUAAAABAQcuBQNydW4ABAVpbm5lcgAFBXZpYUpzAAYIdmlhVmFsdWUABwl2aWFSZWplY3QACAojBQkAIAAQAEEBagsGACAAEAALBgAgABABCwQAEAILBAAQAws=",
  "base64",
);

const log: string[] = [];
let thenCalls = 0;

// A plain object whose `then` is a function is a thenable, exactly as
// PromiseResolve sees it.
const adopted = {
  then(resolve: (value: number) => void): void {
    thenCalls++;
    log.push("then called");
    resolve(99);
  },
};

const throwing = {
  then(): void {
    throw new Error("then");
  },
};

// Reading `then` may throw as well; the promising call rejects with it.
const getter = {
  get then(): unknown {
    throw new Error("getter");
  },
};

// The resolution procedure reads `then` once, so a getter that keeps
// answering is called once and its first function is the one adopted.
let thenReads = 0;
const counted = {
  get then(): (resolve: (value: number) => void) => void {
    thenReads++;
    if (thenReads > 1) throw new Error("read again");
    return (resolve: (value: number) => void): void => {
      resolve(41);
    };
  },
};

function moduleWith(result: object): WebAssembly.Instance {
  const imports = {
    js: {
      fetch: new WebAssembly.Suspending((): object => result),
      plain: (value: number): number => value,
      value: new WebAssembly.Suspending((): number => 7),
      reject: new WebAssembly.Suspending((): Promise<number> =>
        Promise.reject(new Error("no")),
      ),
    },
  } as unknown as WebAssembly.Imports;
  return new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), imports);
}

type WasmCall = (value: number) => number;

const run = WebAssembly.promising(
  moduleWith(adopted).exports.run as WasmCall,
) as (value: number) => Promise<number>;

const pending = run(5);
// `then` runs after the import returns, once the stack has suspended.
console.log("sync", log.join(","), thenCalls);

const value = await pending;
console.log("resumed", value, thenCalls, log.join(","));

const throwingRun = WebAssembly.promising(
  moduleWith(throwing).exports.run as WasmCall,
) as (value: number) => Promise<number>;

try {
  await throwingRun(5);
  console.log("no rejection");
} catch (error) {
  const rejection = error as Error;
  console.log("rejected", rejection.name, rejection.message);
}

const getterRun = WebAssembly.promising(
  moduleWith(getter).exports.run as WasmCall,
) as (value: number) => Promise<number>;

try {
  await getterRun(5);
  console.log("no rejection");
} catch (error) {
  const rejection = error as Error;
  console.log("rejected", rejection.name, rejection.message);
}

const countedRun = WebAssembly.promising(
  moduleWith(counted).exports.run as WasmCall,
) as (value: number) => Promise<number>;

try {
  console.log("counted", await countedRun(5), thenReads);
} catch (error) {
  const rejection = error as Error;
  console.log("counted rejection", rejection.name, rejection.message);
}
