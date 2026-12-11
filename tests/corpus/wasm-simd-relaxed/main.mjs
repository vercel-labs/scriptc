// Relaxed SIMD with deterministic inputs, where every allowed outcome of
// the specification agrees. Boundary inputs whose allowed outcomes differ
// (swizzle indices past 15, dot products with sign bits set in the i8/i7
// operands, madd rounding edges) are excluded from this differential.
const bytes = Buffer.from("AGFzbQEAAAABCQJgAAF/YAABfQMJCAABAAEAAAAAB0QICHJzd2l6emxlAAAEbWFkZAABCmxhbmVzZWxlY3QAAgRybWluAAMFdHJ1bmMABANxMTUABQNkb3QABgZkb3RhZGQABwqxAggsAP0MCgsMDQ4PEBESExQVFhcYGf0MAAECAwQFBgcICQoLDA0OD/2AAv0WBQsdAEMAAMA//RNDAAAAQP0TQwAAgD79E/2FAv0fAAs+AP0MAQEBAQEBAQEBAQEBAQEBAf0MAgICAgICAgICAgICAgICAv0M//////////////////////2JAv0WAAsWAEMAAABA/RNDAACAP/0T/Y0C/R8ACw8AQ83MbED9E/2BAv0bAAsSAEHkAP0QQcgB/RD9kQL9GAALLAD9DAECAwQBAgMEAQIDBAECAwT9DAECAwECAwECAwECAwECAwH9kgL9GAALPgD9DAECAwQBAgMEAQIDBAECAwT9DAECAwECAwECAwECAwECAwH9DAoAAAAAAAAAAAAAAAAAAAD9kwL9GwAL", "base64");
const e = new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
console.log("swizzle", e.rswizzle());
console.log("madd", e.madd());
console.log("laneselect", e.laneselect());
console.log("min", e.rmin());
console.log("trunc", e.trunc());
console.log("q15", e.q15());
console.log("dot", e.dot());
console.log("dotadd", e.dotadd());
