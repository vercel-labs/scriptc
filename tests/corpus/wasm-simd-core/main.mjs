// WebAssembly SIMD translated ahead of time: integer and float lanes,
// saturation, widening, memory, a v128 global and an out-of-bounds trap.
// Node runs the module in V8; the build translates it for the native run,
// and the differential harness compares both outputs.
const bytes = Buffer.from("AGFzbQEAAAABFARgAAF/YAJ/fwF/YAABfWABewF7Aw4NAAAAAQAAAAICAAAAAwUDAQABBisCewD9DBAREhMUFRYXGBkaGxwdHh8LewH9DAAAAAAAAAAAAAAAAAAAAAALB2wPBGFkZDgAAANtaW4AAQdiaXRtYXNrAAIDcTE1AAMDZG90AAQGbmFycm93AAUHc3dpenpsZQAGBHBtaW4ABwduZWFyZXN0AAgDbWVtAAkGZ2xvYmFsAAoEdHJhcAALAmlkAAwBZwMAAmdtAwEKtAINDwBBBf0PQQP9D/1u/RYACxAAQX79EEED/RD9lgH9GAALFgD9DIAAAAAAAAAAgAAAAAAAAAD9ZAsQACAA/RAgAf0Q/YIB/RgACywA/QwBAAIAAwAEAAUABgAHAAgA/QwCAAMABAAFAAYABwAIAAkA/boB/RsACysA/Qz//ywBAAAAAAAAAAAAAAAA/QwAAAAAAAAAAAAAAAAAAAAA/Wb9FgELKwD9DAoLDA0ODxAREhMUFRYXGBn9DAABAgMEBQYHCAkKCwwNDg/9Dv0WAAsWAEMAAIA//RNDAAAAQP0T/eoB/R8ACw4AQwAAIED9E/1q/R8ACyMAQQD9DAABAgMEBQYHCAkKCwwNDg/9CwAAQQD9AAAA/RYDCwcAIwD9FgoLDQBB+v8D/QAAAP0WAAsEACAACw==", "base64");
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
const e = instance.exports;
console.log("add8", e.add8());
console.log("min", e.min());
console.log("bitmask", e.bitmask());
console.log("q15", e.q15(-32768, -32768), e.q15(100, 200));
console.log("dot", e.dot());
console.log("narrow", e.narrow());
console.log("swizzle", e.swizzle());
console.log("pmin", e.pmin());
console.log("nearest", e.nearest());
console.log("mem", e.mem());
console.log("global", e.global());
try {
  e.trap();
  console.log("trap none");
} catch (error) {
  // The wasm corpora read the branded error's `name`, as webassembly-api.mjs
  // does; `constructor.name` is a separate error-object gap outside SIMD.
  console.log("trap", error.name, error instanceof WebAssembly.RuntimeError, error.message);
}
