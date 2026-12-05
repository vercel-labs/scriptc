// @requires-icu
// Intl formatter instances are ordinary objects to JavaScript: V8 accepts a
// NumberFormat, DateTimeFormat or ListFormat as a WeakMap key and a WeakSet
// member, and answers the entry for the same instance. The formatter's own
// methods keep working after it has been used as a key.
const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US");
const listFormat = new Intl.ListFormat("en-US");
const names = new WeakMap<object, string>();
names.set(numberFormat, "number");
names.set(dateFormat, "date");
names.set(listFormat, "list");
console.log(
  names.get(numberFormat),
  names.get(dateFormat),
  names.get(listFormat),
  names.has(new Intl.NumberFormat("en-US")),
);
const seen = new WeakSet<object>();
seen.add(numberFormat);
seen.add(dateFormat);
console.log(seen.has(numberFormat), seen.has(listFormat), seen.has(dateFormat));
console.log(numberFormat.format(1));
