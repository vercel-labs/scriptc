// Every SIMD memory instruction checks its full encoded width, not only the
// lanes a result uses: an access that runs past the end of linear memory
// traps with Node's RuntimeError, even when the memory was grown at run time
// and even when part of the access is still inside the memory. Node runs the
// module in V8; the build translates it for the native run, and the
// differential harness compares both outputs.
const bytes = Buffer.from("AGFzbQEAAAABDgNgAX8Bf2ABfwBgAAF/AxoZAgAAAAAAAAAAAAAAAQAAAAABAQEBAAAAAAUDAQABB9ACGgFtAgAEc2l6ZQAABGxvYWQAAQlsb2FkOHg4X3MAAglsb2FkOHg4X3UAAwpsb2FkMTZ4NF9zAAQKbG9hZDE2eDRfdQAFCmxvYWQzMngyX3MABgpsb2FkMzJ4Ml91AAcLbG9hZDhfc3BsYXQACAxsb2FkMTZfc3BsYXQACQxsb2FkMzJfc3BsYXQACgxsb2FkNjRfc3BsYXQACwVzdG9yZQAMCmxvYWQ4X2xhbmUADQtsb2FkMTZfbGFuZQAOC2xvYWQzMl9sYW5lAA8LbG9hZDY0X2xhbmUAEAtzdG9yZThfbGFuZQARDHN0b3JlMTZfbGFuZQASDHN0b3JlMzJfbGFuZQATDHN0b3JlNjRfbGFuZQAUC2xvYWQzMl96ZXJvABULbG9hZDY0X3plcm8AFgtsb2FkX29mZnNldAAXD2xvYWRfb2Zmc2V0X21heAAYCsoDGQQAPwALCwAgAP0AAAD9FgALCwAgAP0BAAD9GAALCwAgAP0CAAD9GAALCwAgAP0DAAD9GwALCwAgAP0EAAD9GwALDAAgAP0FAAD9HQCnCwwAIAD9BgAA/R0ApwsLACAA/QcAAP0WAAsLACAA/QgAAP0YAAsLACAA/QkAAP0bAAsMACAA/QoAAP0dAKcLGgAgAP0MAAAAAAAAAAAAAAAAAAAAAP0LAAALHgAgAP0MAAAAAAAAAAAAAAAAAAAAAP1UAAAA/RYACx4AIAD9DAAAAAAAAAAAAAAAAAAAAAD9VQAAAP0YAAseACAA/QwAAAAAAAAAAAAAAAAAAAAA/VYAAAD9GwALHwAgAP0MAAAAAAAAAAAAAAAAAAAAAP1XAAAA/R0ApwsbACAA/QwAAAAAAAAAAAAAAAAAAAAA/VgAAAALGwAgAP0MAAAAAAAAAAAAAAAAAAAAAP1ZAAAACxsAIAD9DAAAAAAAAAAAAAAAAAAAAAD9WgAAAAsbACAA/QwAAAAAAAAAAAAAAAAAAAAA/VsAAAALCwAgAP1cAAD9GwALDAAgAP1dAAD9HQCnCwsAIAD9AAAQ/RYACw8AIAD9AAD/////D/0WAAs=", "base64");
const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
const e = instance.exports;
const WIDTH = {
  load: 16,
  load8x8_s: 8,
  load8x8_u: 8,
  load16x4_s: 8,
  load16x4_u: 8,
  load32x2_s: 8,
  load32x2_u: 8,
  load8_splat: 1,
  load16_splat: 2,
  load32_splat: 4,
  load64_splat: 8,
  store: 16,
  load8_lane: 1,
  load16_lane: 2,
  load32_lane: 4,
  load64_lane: 8,
  store8_lane: 1,
  store16_lane: 2,
  store32_lane: 4,
  store64_lane: 8,
  load32_zero: 4,
  load64_zero: 8,
};
function report(label, fn) {
  try {
    console.log(label, fn());
  } catch (error) {
    // Read the branded error's `name` (webassembly-api.mjs does the same)
    // and check the RuntimeError brand, rather than `constructor.name`.
    console.log(label, "trap", error.name, error instanceof WebAssembly.RuntimeError, error.message);
  }
}
console.log("size", e.size());
for (const [op, width] of Object.entries(WIDTH)) {
  // In bounds: the last `width` bytes of the page. The memory starts zeroed.
  report(op + "-ok", () => e[op](65536 - width));
  // Out of bounds: one byte past the last whole access that fits.
  report(op + "-oob", () => e[op](65537 - width));
  // Out of bounds from the first byte: nothing of the access is in memory.
  report(op + "-past", () => e[op](65536));
}
// A memarg offset adds to the address in 64 bits: the access traps when the
// sum runs past the memory, and an offset of 0xffffffff never fits.
report("offset-ok", () => e.load_offset(65504));
report("offset-oob", () => e.load_offset(65505));
report("offset-max", () => e.load_offset_max(0));
report("offset-max-high", () => e.load_offset_max(4294967295));
console.log("memory-clean", new Uint8Array(e.m.buffer).every((b) => b === 0));
// A host memory.grow is visible to the translated code: an access that was
// out of bounds before the grow is in bounds after it, and the new end is
// checked again.
console.log("grow", e.m.grow(1));
console.log("size2", e.size());
report("grown-ok", () => e.load(131056));
report("grown-oob", () => e.load(131057));
report("grown-store-oob", () => e.store(131057));
console.log("memory-clean2", new Uint8Array(e.m.buffer).every((b) => b === 0));
