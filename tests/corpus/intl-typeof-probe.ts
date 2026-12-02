// The same probe in a typed source: the static answer, as in Node.
const has = typeof Intl.ListFormat !== "function";
console.log(has);
console.log(typeof Intl.Collator, typeof Intl.NumberFormat);
