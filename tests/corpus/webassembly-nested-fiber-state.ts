// A WebAssembly export that calls an import, and an import that starts an
// async function whose synchronous prefix calls the same instance again. The
// nested export entry runs while the outer call is still live, on a stack of
// its own or on the caller's, and each stack's WebAssembly execution state
// (its trap entry, externref keeps and stack limit) belongs to that stack:
// the inner call counts down normally, the outer call resumes with its own
// entry intact, and freeing the inner stack's state leaves nothing behind.
// The module text is tests/wasm-spec/corpus/fiber-nested.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAAF/YAF/AX8CDAECanMFaW5uZXIAAAMDAgEABw8CBWNvdW50AAEDcnVuAAIKIQIVACAARQR/QQAFQQEgAEEBaxABagsLCQAQAEEFEAFqCw==",
  "base64",
);

const module = new WebAssembly.Module(moduleBytes);

let count = (n: number): number => n;
let run = (): number => 0;

async function startInner(): Promise<void> {
  console.log("inner", count(5));
  await Promise.resolve();
}

const imports = {
  js: {
    inner: (): number => {
      void startInner();
      return 3;
    },
  },
} as unknown as WebAssembly.Imports;

const instance = new WebAssembly.Instance(module, imports);
count = instance.exports.count as (n: number) => number;
run = instance.exports.run as () => number;
console.log("outer", run());
