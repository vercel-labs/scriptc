// The program from #5461, verbatim: an optional access to the global Buffer
// constructor's brand check. Node prints `true false false`, and the compiled
// binary prints the same, because the standard library's Buffer global is
// never nullish and the guarded call is the brand check the direct call is
// (tests/corpus/optional-buffer-brand-check.ts covers the typed shapes).
function isBuffer(value) {
  return globalThis.Buffer?.isBuffer(value) ?? false;
}
console.log(isBuffer(Buffer.from("a")), isBuffer(new Uint8Array(0)), isBuffer(null));
