// A function declaration's `prototype` in typed code: the read is the own
// prototype object (`any` to the checker), the write replaces the property,
// and its descriptor is the spec's writable, non-enumerable,
// non-configurable data property.

function describe(this: any): void {}

const defaultPrototype = describe.prototype as any;
console.log(typeof defaultPrototype, defaultPrototype.constructor === describe);

describe.prototype = { greet: "hi" } as any;
console.log((describe.prototype as any).greet);

const descriptor = Object.getOwnPropertyDescriptor(describe, "prototype")!;
console.log(
  descriptor.writable,
  descriptor.enumerable,
  descriptor.configurable,
  typeof descriptor.value,
);
