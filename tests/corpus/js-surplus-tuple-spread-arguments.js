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

// The last argument is read BEFORE the surplus operand runs: when the operand
// writes the variable the argument reads, the call still sees the old value.
let x = 1;
/** @returns {[number, number]} */
function set2() {
  note("set2");
  x = 2;
  return [3, 4];
}
console.log(one(x, ...set2()));
console.log(x);
// The same for a constructor's last argument.
let y = "before";
/** @returns {[number, number]} */
function setY() {
  note("setY");
  y = "after";
  return [5, 6];
}
console.log(new Box(y, ...setY()).a);
console.log(y);
// The same for a function-local binding the operand's closure writes.
function local() {
  let n = 10;
  /** @returns {[number, number]} */
  const bump = () => {
    note("bump");
    n = 20;
    return [7, 8];
  };
  console.log(one(n, ...bump()));
  console.log(new Box(n, ...bump()).a);
  console.log(n);
}
local();
// A typed parameter reads a plain local the spread's operand assigns: the
// call still passes the value from before the assignment.
/** @param {number} a */
function num(a) {
  return a;
}
function plainLocal() {
  let n = 10;
  console.log(num(n, ...(/** @type {[number, number]} */ ((n = 20), pair("plain")))));
  console.log(n);
}
plainLocal();

// A callee with no parameter at all still runs the surplus operand, before
// its own body.
function none() {
  note("none body");
  return "none";
}
console.log(none(...pair("none surplus")));

class Empty {
  constructor() {
    note("Empty ctor");
    this.n = 0;
  }
}
console.log(new Empty(...pair("Empty surplus")).n);
// Every operand ran, in source order.
console.log(log.join(" | "));
