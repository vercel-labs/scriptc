class Even {
  static [Symbol.hasInstance](value) {
    return typeof value === "number" && value % 2 === 0;
  }
}
class EvenSub extends Even {}
console.log(4 instanceof EvenSub, 3 instanceof EvenSub, 0 instanceof EvenSub);
function AcceptsEverything() {}
Object.defineProperty(AcceptsEverything, Symbol.hasInstance, { value: () => true });
console.log({} instanceof AcceptsEverything, "value" instanceof AcceptsEverything);
