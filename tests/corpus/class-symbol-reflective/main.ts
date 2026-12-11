const K = Symbol.for("reflect-key");

class Holder {
  [K]: number = 7;
  plain = "p";
}

const holder = new Holder();
console.log(Reflect.get(holder, K));
console.log(Reflect.has(holder, K), K in holder);
const descriptor = Object.getOwnPropertyDescriptor(holder, K);
console.log(descriptor?.value, descriptor?.enumerable);
console.log(Reflect.ownKeys(holder).filter((key) => typeof key === "symbol").length);
