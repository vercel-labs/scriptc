// Defining a class that extends a built-in with no subclass layout runs no
// constructor, so a module that only defines, stores or compares the class
// starts up as it does under Node (#5450). Constructing the subclasses is the
// part native code still refuses, and nothing here constructs one.
var Encode = class extends TransformStream {
  constructor() {
    super({ transform(value, controller) { controller.enqueue(String(value)); } });
  }
};

class Copy extends TransformStream {}

var Param = class extends TransformStream {
  constructor(options) {
    super(options);
  }
};

const adapters = [Encode, Copy];
console.log("ready", typeof Encode, typeof Copy, Encode.name, Copy.name);
console.log(adapters.length, adapters[0] === Encode, adapters[1] === Copy);

// The chain Node links at the definition, before anything constructs: the
// subclass prototype inherits from the base's prototype and the class value
// from the base class, so a startup check on the chain answers as in Node.
class Derived extends Copy {}
console.log(
  "chain",
  Object.getPrototypeOf(Copy.prototype) === TransformStream.prototype,
  Object.getPrototypeOf(Copy) === TransformStream,
  Copy.prototype.constructor === Copy,
);
console.log(
  "derived",
  Object.getPrototypeOf(Derived.prototype) === Copy.prototype,
  Object.getPrototypeOf(Derived) === Copy,
  Object.getPrototypeOf(Copy.prototype) === Object.prototype,
);
