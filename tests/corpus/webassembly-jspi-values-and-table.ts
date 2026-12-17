// WebAssembly.Suspending and WebAssembly.SuspendError as first-class values
// (including on globalThis.WebAssembly), plus JSPI through a Wasm Table and
// call_indirect.
//
// Module WAT:
// (module
//   (type $t0 (func (param i32) (result i32)))
//   (import "js" "fetch" (func $fetch (type $t0)))
//   (table $tbl (export "tbl") 2 funcref)
//   (elem (i32.const 0) func $fetch $run)
//   (func $run (export "run") (param i32) (result i32)
//     (i32.add (local.get 0) (call_indirect (type $t0) (local.get 0) (i32.const 0)))))
const tableModuleBytes = Buffer.from(
  "AGFzbQEAAAABBgFgAX8BfwIMAQJqcwVmZXRjaAAAAwIBAAQEAXAAAgcNAgN0YmwBAANydW4AAQkIAQBBAAsCAAEKDgEMACAAIABBABEAAGoL",
  "base64",
);

// 0. Construct a SuspendError before reading WebAssembly.SuspendError as a value.
const earlyErr: unknown = new WebAssembly.SuspendError("early");

// 1. WebAssembly.Suspending and WebAssembly.SuspendError as values.
const S: any = WebAssembly.Suspending;
const E: any = WebAssembly.SuspendError;
const P: any = WebAssembly.promising;
const ns: any = globalThis.WebAssembly;

console.log(
  "values",
  typeof S,
  S.name,
  S.length,
  S === ns.Suspending,
  typeof E,
  E.name,
  E.length,
  E === ns.SuspendError,
  P === ns.promising,
  earlyErr instanceof E,
);

// 2. Constructing and calling WebAssembly.Suspending via stored value.
const susp = new S(async (x: number) => {
  await Promise.resolve();
  return x * 10;
});
console.log(
  "susp-instanceof",
  susp instanceof S,
  susp instanceof WebAssembly.Suspending,
  ({} as unknown) instanceof S,
);
try {
  S(() => 1);
  console.log("susp-no-new-missed");
} catch (err: any) {
  console.log("susp-no-new", err.name, err.message);
}

// 3. Constructing and calling WebAssembly.SuspendError via stored value.
const errNew = new E("from-new");
const errCall = E("from-call");
console.log(
  "err-new",
  errNew.name,
  errNew.message,
  errNew instanceof E,
  errNew instanceof WebAssembly.SuspendError,
  errNew instanceof Error,
);
console.log(
  "err-call",
  errCall.name,
  errCall.message,
  errCall instanceof E,
  errCall instanceof WebAssembly.SuspendError,
  errCall instanceof Error,
);

// 4. JSPI through call_indirect and Table.get() wrapped with WebAssembly.promising.
const inst = new WebAssembly.Instance(new WebAssembly.Module(tableModuleBytes), {
  js: { fetch: susp },
} as unknown as WebAssembly.Imports);
const tbl = inst.exports.tbl as WebAssembly.Table;
const runExport = P(inst.exports.run) as (x: number) => Promise<number>;
const runViaTable = P(tbl.get(1)) as (x: number) => Promise<number>;
const importViaTable = P(tbl.get(0)) as (x: number) => Promise<number>;
console.log("table-jspi", await runExport(4), await runViaTable(7), await importViaTable(3));

// 5. Thrown SuspendError is instanceof the stored SuspendError constructor value.
try {
  (inst.exports.run as (x: number) => number)(4);
} catch (err: any) {
  console.log(
    "thrown-instanceof",
    err.name,
    err instanceof E,
    err instanceof WebAssembly.SuspendError,
    err instanceof Error,
  );
}
