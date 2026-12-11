// A JSDoc-typed parameter documents the values a function usually takes, not
// a promise about the value a JavaScript caller passes. A record that lacks
// properties the annotation names is legal JavaScript: the parameter holds
// the record as written, and a read of a property it lacks answers undefined.
/** @param {{ name: string, size: number, note: string }} value */
function describe(value) {
  return [value.name, value.size, value.note];
}

/** @param {{ a: number, b: number, c: number }} value */
function total(value) {
  return value.a + value.b + value.c;
}

const partial = { name: "card" };
console.log(JSON.stringify(describe(partial)));
console.log(describe(partial).length);
console.log(describe(partial)[1] === undefined);

const single = { a: 1 };
console.log(total(single));
console.log(Number.isNaN(total(single)));
console.log(total({ a: 2, b: 3, c: 4 }));
console.log(JSON.stringify(describe({ name: "full", size: 3, note: "ok" })));
