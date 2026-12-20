// A block, loop or if whose type is a type index above 63 encodes that index
// as a multi-byte signed LEB128 (0xc0 0x00 for index 64). The decoder reads
// the whole operand as a type index, as Node does, instead of taking the
// first byte for a value type and rejecting a valid module.
const bytes = Buffer.from("AGFzbQEAAAAByAFCYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAAAYAABfwMDAcEABwcBA3J1bgAACgoBCAACwAALQSoL", "base64");
const module = new WebAssembly.Module(bytes);
console.log(WebAssembly.validate(bytes));
const instance = new WebAssembly.Instance(module, {});
console.log((instance.exports.run as () => number)());
