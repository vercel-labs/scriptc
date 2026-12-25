// new.target in a plain function is lowered only when the program proves no
// 'new' site names the function and the function never escapes. Each shape
// below keeps the named refusal.

// Exported from its module.
export function exported(): boolean {
  return new.target === undefined;
}

// Handed on (stored where another value could call or construct it).
function handedOn(): boolean {
  return new.target === undefined;
}
const box = [handedOn];

// Named by a 'new' site.
function constructed(): boolean {
  return new.target === undefined;
}
console.log(new (constructed as unknown as new () => boolean)());

console.log(exported(), box);

// Its prototype exposes its constructor: the alias could be constructed.
function withPrototype(): boolean {
  return new.target === undefined;
}
const viaPrototype = withPrototype.prototype.constructor;

// A named function expression stored in an object property is reachable
// through the object, not only through its internal name.
const holder = {
  method: function inner(): boolean {
    return new.target === undefined;
  },
};

console.log(viaPrototype, holder);

// Returned to a caller that constructs it through another binding: the
// caller can build the function, so its new.target is not undefined.
function returned(): () => boolean {
  function inner(): boolean {
    return new.target === undefined;
  }
  return inner;
}
const returnedBinding = returned();
console.log(new (returnedBinding as unknown as new () => boolean)());
