// A `delete` whose value an expression uses, on a receiver the compiler holds
// as dynamic: strict code answers `true` for every delete that completes and
// throws Node's TypeError for a non-configurable own property, so the delete
// runs and its own result is the answer. This is the shape a minified bundle
// produces (`drop && delete o.format`), which used to keep its SC1090 fence.
export {};

function clear(object: any, drop: boolean): boolean {
  return drop && delete object.format;
}

const schema: any = { format: "time", keep: 1 };
console.log(clear(schema, true), JSON.stringify(schema));
console.log(clear(schema, false), JSON.stringify(schema));

// An absent property answers `true` too, and a computed key deletes the same
// member the dot form does.
console.log(delete schema.missing);
const key = "keep";
console.log(delete schema[key], Object.keys(schema).length);

// A non-configurable own property throws instead of answering `false`, and it
// stays where it was.
const fixed: any = {};
Object.defineProperty(fixed, "locked", { value: 1, configurable: false });
try {
  console.log(delete fixed.locked);
} catch (error: any) {
  console.log(error.name, error.message);
}
console.log(Object.hasOwn(fixed, "locked"), fixed.locked);

// The same delete inside a logical operand, whose value the program uses: a
// short-circuited left operand leaves the member alone.
const strictOff = false;
console.log(strictOff || delete fixed.nothing, Object.hasOwn(fixed, "nothing"));
console.log(strictOff && delete schema.format, JSON.stringify(schema));

// A numeric bracket key names the same member the string spelling does, and a
// member of a nested untyped receiver deletes from that object.
const numbered: any = { 1: "one", 2: "two" };
console.log(delete numbered[1], JSON.stringify(numbered));
const nested: any = { deep: { x: 1, y: 2 } };
console.log(delete nested.deep.y, JSON.stringify(nested));

// A symbol key removes the symbol-keyed member and keeps the symbol itself as
// the key's identity.
const tag = Symbol("tag");
const tagged: any = { [tag]: 1, plain: 2 };
console.log(delete tagged[tag], tagged[tag], Object.getOwnPropertySymbols(tagged).length);
console.log(JSON.stringify(tagged));

// Deleting an inherited member leaves the prototype alone.
const base = { inherited: 1 };
const derived: any = Object.create(base);
derived.own = 2;
console.log(delete derived.inherited, derived.inherited, Object.keys(derived).length);

// A nullish receiver throws ToObject's TypeError before the key's
// ToPropertyKey, so a key object's toString never runs for it, in either
// position. A receiver that is there still converts the key.
let hooks = 0;
const hook: any = {
  toString(): string {
    hooks += 1;
    return "k";
  },
};
function attempt(recv: any, key: any): string {
  try {
    return String(delete recv[key]);
  } catch (error: any) {
    return `${error.name}: ${error.message}`;
  }
}
console.log(attempt(null, hook), hooks);
console.log(attempt(undefined, hook), hooks);
// The subscript expression itself still runs; only its ToPropertyKey waits
// for the receiver's ToObject.
let keyEvaluations = 0;
function keyExpr(): any {
  keyEvaluations += 1;
  return hook;
}
function attemptSubscript(recv: any): string {
  try {
    return String(delete recv[keyExpr()]);
  } catch (error: any) {
    return `${error.name}: ${error.message}`;
  }
}
console.log(attemptSubscript(null), keyEvaluations, hooks);
try {
  delete (null as any)[hook];
} catch (error: any) {
  console.log("statement", error.name, hooks);
}
console.log(attempt({ k: 1 }, hook), hooks);

// An array's absent name deletes to `true`; `length` is non-configurable and
// throws in strict code; an index beyond the length is absent; and an index
// inside it leaves a hole.
const list: any = [1, 2, 3];
console.log(delete list.missing);
try {
  console.log(delete list.length);
} catch (error: any) {
  console.log(error.name, error.message);
}
console.log(list.length, JSON.stringify(list));
console.log(delete list[9]);
console.log(delete list[0], JSON.stringify(list), list.length);
