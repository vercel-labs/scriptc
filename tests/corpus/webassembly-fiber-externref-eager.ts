// An externref that a Wasm call reads into a local can be dropped by a store
// on another stack: here the import starts an async function whose
// synchronous prefix clears the table slot while `run` still holds the old
// value. The overwritten reference must stay alive until no Wasm call on the
// thread is live, not just until the stack that stored it returns. The
// module text is tests/wasm-spec/corpus/fiber-externref.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABDANgAABgAW8AYAABbwIRAQJqcwpzdGFydElubmVyAAADBQQBAAICBAQBbwABBywFBHJlZnMBAAZzZXRSZWYAAQhjbGVhclJlZgACB3JlYWRSZWYAAwNydW4ABAopBAgAQQAgACYACwgAQQDQbyYACwYAQQAlAAsOAQFvQQAlACEAEAAgAAs=",
  "base64",
);

const ref = { marker: 41 };
type Run = () => unknown;

let instance: WebAssembly.Instance;

async function startInner(): Promise<void> {
  // Runs with a WebAssembly record of its own: the store below drops the
  // table's reference while `run` still holds the value in a local.
  (instance.exports.clearRef as () => void)();
  await Promise.resolve();
}

const imports = {
  js: {
    startInner: (): void => {
      void startInner();
    },
  },
} as unknown as WebAssembly.Imports;

instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes), imports);
(instance.exports.setRef as (value: unknown) => void)(ref);

const saved = (instance.exports.run as Run)() as { marker: number };
console.log(saved.marker, (instance.exports.readRef as Run)() === null);
