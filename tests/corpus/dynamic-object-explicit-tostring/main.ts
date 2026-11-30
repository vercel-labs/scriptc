// An explicit .toString() on a plain dynamic object is the inherited
// Object.prototype.toString, not ToString: Symbol.toPrimitive belongs to
// String(value) and templates, as in Node.

const plain: any = {
  [Symbol.toPrimitive]() {
    console.log("prim ran");
    return "custom";
  },
};

console.log(plain.toString());
console.log(String(plain));
