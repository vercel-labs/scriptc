// A BigInt property name in a JavaScript object literal is the decimal
// spelling of the key, exactly at any width. TypeScript's inferred literal
// type omits these keys, so the object holds them only at run time.
const names = { 0n: "NONE", 1n: "ON_ERROR" };
console.log(Object.keys(names).join(","), names["1"]);

const table = { 0x10n: "hex", 1_000n: "sep", 9007199254740993n: "wide" };
console.log(Object.keys(table).join(","));
console.log(table["16"], table["1000"], table["9007199254740993"]);
console.log(JSON.stringify(table));
