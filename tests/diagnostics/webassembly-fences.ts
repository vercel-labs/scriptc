// The parts of the WebAssembly API scriptc does not implement yet refuse at
// each reached use, in each spelling. compile, compileStreaming, instantiate,
// instantiateStreaming, validate, the Module, Instance, Memory, Table, Global,
// Tag and Exception constructors, Module.imports, exports and customSections,
// and the error classes compile (tests/corpus/webassembly-*, and the streaming
// call forms in tests/corpus/wasm-streaming-response.ts).
async function load(bytes: Uint8Array): Promise<void> {
  const module = await WebAssembly.compile(bytes);
  console.log(WebAssembly.Module.imports(module).length);
  const streaming = WebAssembly.instantiateStreaming;
  console.log(streaming);
  const Ctor = WebAssembly.Module;
  console.log(Ctor);
  const Memory = WebAssembly.Memory;
  console.log(new Memory({ initial: 1 }));
  // The v128 boundary's supported spelling is `global.valueOf()`
  // (tests/corpus/wasm-simd-jsapi); referencing the method through the
  // prototype is a separate surface and refuses here.
  const valueOf = WebAssembly.Global.prototype.valueOf;
  console.log(valueOf.call(undefined));
}

await load(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
