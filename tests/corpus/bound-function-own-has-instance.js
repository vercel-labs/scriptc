// OrdinaryHasInstance asks the right-hand value's @@hasInstance method before
// anything else, and a bound function can carry its own predicate: instanceof
// on it answers that predicate, not the bound target's prototype chain.
function Target() {}
const bound = Target.bind(null);
Object.defineProperty(bound, Symbol.hasInstance, {
  value(value) {
    return value === 42;
  },
});

function check(ctor, value) {
  return value instanceof ctor;
}

console.log("own", check(bound, 42), check(bound, 43), check(bound, {}));
console.log("target", new Target() instanceof bound, {} instanceof Target);

const plain = Target.bind(null);
console.log("plain", new Target() instanceof plain, {} instanceof plain);
