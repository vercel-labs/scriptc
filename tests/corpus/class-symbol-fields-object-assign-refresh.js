const baseKey = Symbol.for("base-key");
const extra = Symbol.for("extra-key");
class Base {
  [baseKey];
}
class Extended extends Base {
  [extra] = false;
}
const raw = new Extended();
const table = Object.assign(raw, { x: 1 });
table[baseKey] = 7;
table[extra] = true;
console.log("mid", table[baseKey], table[extra]);
const result = Object.assign(table, {
  mark() {
    return table;
  },
});
console.log(raw === table, table === result, result[baseKey], result[extra], result.x, typeof result.mark);
