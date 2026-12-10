// A cast from a checked-dynamic value to a partial record is erased in
// TypeScript. A member that is null at run time reads as Node reads it, even
// though the declared member type says object: the cast must not validate a
// field the program never claimed was present.
interface Envelope {
  module: { kind: string };
}
const envelope = JSON.parse('{"module":null}') as Partial<Envelope>;
console.log(envelope.module);
// The same in a function-local binding, read on the next line.
function readEnvelope(text: string): unknown {
  const parsed = JSON.parse(text) as Partial<Envelope>;
  return parsed.module;
}
console.log(readEnvelope('{"module":null}'));
