// A v128 signature has no JavaScript representation: WebAssembly.promising
// still wraps the export (as in Node), and calling the wrapper throws the same
// TypeError an ordinary export call throws, before any frame is entered. The
// module text is tests/wasm-spec/corpus/jspi-simd.wat.
const moduleBytes = Buffer.from(
  "AGFzbQEAAAABCgJgAAF7YAF/AX8DAwIAAQcRAgR3aWRlAAAGbmFycm93AAEKGwIUAP0MAQAAAAIAAAADAAAABAAAAAsEACAACw==",
  "base64",
);

const instance = new WebAssembly.Instance(new WebAssembly.Module(moduleBytes));

const promised = WebAssembly.promising(instance.exports.wide as Function) as () => unknown;
console.log(typeof promised);
try {
  promised();
} catch (e) {
  const error = e as Error;
  console.log("wide:", error.name, error.message);
}
try {
  (instance.exports.wide as () => unknown)();
} catch (e) {
  const error = e as Error;
  console.log("direct:", error.name, error.message);
}
const narrow = WebAssembly.promising(instance.exports.narrow as (value: number) => number) as (
  value: number,
) => Promise<number>;
console.log(await narrow(41));
