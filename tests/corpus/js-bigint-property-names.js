const names = Object.freeze({
  NONE: 0n,
  0n: "NONE",
  0x10n: "HEX",
  1_000n: "THOUSAND",
  9007199254740993n: "LARGE",
});

console.log(Object.keys(names).join(","));
console.log(names.NONE, names[0], names["16"], names["1000"], names["9007199254740993"]);
console.log(Object.keys({ label: "one", 1n: "ONE" }).join(","));

const callbacks = { 0x10n: () => "called" };
console.log(callbacks["16"].name, callbacks["16"]());
