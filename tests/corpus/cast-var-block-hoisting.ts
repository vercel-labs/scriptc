// `var` hoists to the function: a block-nested declaration whose value a
// cast produced is read outside the block. A var binding keeps the checked
// conversion (the lenient storage lives in the declaring statement list),
// and a value that fits the claimed record reads as Node's does.
interface Envelope {
  module: { kind: string };
}
function moduleOf(): unknown {
  {
    var env = JSON.parse('{"module":{"kind":"x"}}') as Partial<Envelope>;
  }
  return env.module;
}
console.log(moduleOf());
