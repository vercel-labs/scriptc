// @requires-icu
// Intl formatters are ordinary object keys of a WeakMap in Node. The native
// NumberFormat and DateTimeFormat handles are keyed weakly too, and a key
// deleted is gone.
const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US");
const byFormat = new WeakMap<object, string>();
byFormat.set(numberFormat, "number");
byFormat.set(dateFormat, "date");
console.log(byFormat.get(numberFormat), byFormat.get(dateFormat));
byFormat.delete(numberFormat);
console.log(byFormat.has(numberFormat), byFormat.has(dateFormat));
