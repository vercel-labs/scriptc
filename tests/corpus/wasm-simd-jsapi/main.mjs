// The v128 JavaScript boundary: calls, globals, a JavaScript-backed import
// and wasm-to-wasm linking. Node's behavior is the oracle.
const core = Buffer.from("AGFzbQEAAAABFARgAAF/YAJ/fwF/YAABfWABewF7Aw4NAAAAAQAAAAICAAAAAwUDAQABBisCewD9DBAREhMUFRYXGBkaGxwdHh8LewH9DAAAAAAAAAAAAAAAAAAAAAALB2wPBGFkZDgAAANtaW4AAQdiaXRtYXNrAAIDcTE1AAMDZG90AAQGbmFycm93AAUHc3dpenpsZQAGBHBtaW4ABwduZWFyZXN0AAgDbWVtAAkGZ2xvYmFsAAoEdHJhcAALAmlkAAwBZwMAAmdtAwEKtAINDwBBBf0PQQP9D/1u/RYACxAAQX79EEED/RD9lgH9GAALFgD9DIAAAAAAAAAAgAAAAAAAAAD9ZAsQACAA/RAgAf0Q/YIB/RgACywA/QwBAAIAAwAEAAUABgAHAAgA/QwCAAMABAAFAAYABwAIAAkA/boB/RsACysA/Qz//ywBAAAAAAAAAAAAAAAA/QwAAAAAAAAAAAAAAAAAAAAA/Wb9FgELKwD9DAoLDA0ODxAREhMUFRYXGBn9DAABAgMEBQYHCAkKCwwNDg/9Dv0WAAsWAEMAAIA//RNDAAAAQP0T/eoB/R8ACw4AQwAAIED9E/1q/R8ACyMAQQD9DAABAgMEBQYHCAkKCwwNDg/9CwAAQQD9AAAA/RYDCwcAIwD9FgoLDQBB+v8D/QAAAP0WAAsEACAACw==", "base64");
const imported = Buffer.from("AGFzbQEAAAABCgJgAXsBe2AAAX8CCAEBbQJpZAAAAwIBAQcFAQFoAAEKGwEZAP0MBwcHBwcHBwcHBwcHBwcHBxAA/RYACw==", "base64");
const global = Buffer.from("AGFzbQEAAAABBQFgAAF/AggBAW0BZwN7AAMCAQAHBQEBcAAACgkBBwAjAP0WCgs=", "base64");
const instance = new WebAssembly.Instance(new WebAssembly.Module(core), {});
const e = instance.exports;
function show(label, fn) {
  try {
    console.log(label, fn());
  } catch (error) {
    console.log(label, error.constructor.name + ": " + error.message);
  }
}
show("call-v128", () => e.id(1));
show("global-value", () => e.g.value);
show("global-set", () => {
  e.gm.value = 1;
  return "set";
});
// Reading a v128 Global through valueOf throws Node's TypeError, as the
// value getter and setter do. The annotation selects the typed Global
// lowering; referencing WebAssembly.Global.prototype.valueOf as a value is
// a separate, unsupported surface (SC2020, see the limitations page).
/** @type {WebAssembly.Global} */
const gm = e.gm;
show("global-valueOf", () => gm.valueOf());
const jsImport = new WebAssembly.Instance(new WebAssembly.Module(imported), {
  m: { id(value) { return value; } },
});
show("js-import", () => jsImport.exports.h());
const wasmImport = new WebAssembly.Instance(new WebAssembly.Module(imported), { m: e });
console.log("wasm-import", wasmImport.exports.h());
const globalImport = new WebAssembly.Instance(new WebAssembly.Module(global), { m: e });
console.log("global-import", globalImport.exports.p());
