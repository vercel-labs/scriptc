// Surplus arguments of a fixed tuple spread: JavaScript evaluates every
// argument left to right before the call and then drops the ones the callee's
// parameter list has no room for. A spread of a tuple whose length is known at
// compile time flattens into the callee's POSITIONAL slots, so the operand's
// own call still has to run at the spread's position in source order — even
// when the first element it yields is already past the last parameter.
const log = [];

function note(what) {
  log.push(what);
  return what;
}

/** @returns {[number, number]} */
function pair(tag) {
  note(tag);
  return [1, 2];
}

function one(a) {
  return a;
}

function two(a, b) {
  return a + b;
}

class Box {
  constructor(a) {
    this.a = a;
  }
}

// The tuple starts one position past the only parameter: the call passes `a`
// alone, and the operand runs after it.
console.log(one(note("ordinal"), ...pair("surplus")));
// The tuple's first element fills the parameter; the second is surplus.
console.log(one(...pair("filling")));
// A surplus tuple spread into `new` runs its operand too, and the receiver
// reads the parameter the constructor names.
console.log(new Box(note("ctor"), ...pair("ctor surplus")).a);
// A tuple spread that fills both parameters runs its operand exactly once.
console.log(two(note("first"), ...pair("both")));
// Every operand ran, in source order.
console.log(log.join(" | "));
