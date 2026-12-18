// FormData's iteration members: entries(), keys() and values() step the
// live entry list in insertion order, the form itself iterates its pairs
// (spread, Array.from, for-of), and forEach calls back with (value, name,
// form) under the given thisArg, all as Node answers them.

const form = new FormData();
form.append("a", "1");
form.append("b", new File(["xy"], "b.txt"));
form.append("a", "2");
console.log([...form].map(([key, value]) => [key, typeof value === "string" ? value : value.name]));
console.log([...form.keys()], [...form.values()].map((v) => (typeof v === "string" ? v : v.name)));
const seen = [];
form.forEach((value, key, self) => {
  seen.push([key, typeof value === "string" ? value : value.name, self === form]);
}, { tag: 1 });
console.log(JSON.stringify(seen));
console.log(Array.from(form).length, Array.from(form.entries()).length);
const iterator = form.entries();
console.log(JSON.stringify(iterator.next().value[0]), iterator.next().done);
try {
  form.forEach("nope");
} catch (error) {
  console.log("bad callback", error.name, error.message);
}
try {
  form.forEach();
} catch (error) {
  console.log("no callback", error.name, error.message);
}

// Every method Node's FormData has reads as a function value with Node's
// Function.prototype.length, and each one can be borrowed.
const proto = FormData.prototype;
console.log("append", typeof proto.append, proto.append.length);
console.log("delete", typeof proto.delete, proto.delete.length);
console.log("entries", typeof proto.entries, proto.entries.length);
console.log("forEach", typeof proto.forEach, proto.forEach.length);
console.log("get", typeof proto.get, proto.get.length);
console.log("getAll", typeof proto.getAll, proto.getAll.length);
console.log("has", typeof proto.has, proto.has.length);
console.log("keys", typeof proto.keys, proto.keys.length);
console.log("set", typeof proto.set, proto.set.length);
console.log("values", typeof proto.values, proto.values.length);
const borrowedForm = new FormData();
borrowedForm.append("a", "1");
const borrowedForEach = FormData.prototype.forEach;
borrowedForEach.call(borrowedForm, (value, key) => console.log("borrowed", key, value));
const borrowedKeys = FormData.prototype.keys;
console.log([...borrowedKeys.call(borrowedForm)]);
