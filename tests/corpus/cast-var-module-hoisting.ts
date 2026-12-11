// A module-level `var` hoists to the module: a block-nested declaration
// whose cast value is read later keeps the checked conversion, and a value
// that fits the claimed record reads as Node's does.
interface Envelope {
  module: { kind: string };
}
{
  var env = JSON.parse('{"module":{"kind":"x"}}') as Partial<Envelope>;
}
console.log(env.module);
