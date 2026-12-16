const names = { 0n: "NONE", 1n: "ON_ERROR", 0x10n: "SIXTEEN", 1_000n: "THOUSAND" };
console.log(Object.keys(names).join(","));
console.log(names["1"], names["16"], names["1000"]);
const callable = { 2n: function named() { return "two"; }, 3n: () => "three" };
console.log(callable["2"](), callable["2"].name, callable["3"].name);
console.log(JSON.stringify({ 4n: 4 }));
const mixed = { 5n: "five", 6: "six" };
console.log(Object.keys(mixed).join(","), mixed["5"], mixed["6"]);
for (const key in mixed) console.log(key);
