// Callee-flow forms the carrier follows: a class instance field, an object
// spread copy and a collection iteration all keep the void producer's answer.
class Field {
  /** @type {() => void} */
  fn = () => 42;
  run() {
    return this.fn();
  }
}
console.log("field", new Field().run());

/** @type {() => void} */
const spreadValue = () => 42;
const spread = { ...{ cb: spreadValue } };
console.log("spread", spread.cb());

/** @type {() => void} */
const iterValue = () => 42;
for (const f of new Set([iterValue])) console.log("iter", f());
