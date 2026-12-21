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
