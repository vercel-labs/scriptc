// A cast of a dynamic value another name still holds is erased: the cast
// binding reads the dynamic value itself, so a write through the other name
// is visible through the binding, as it is in Node.
interface Envelope {
  module: { kind: string };
}
const parsed = JSON.parse('{"module":{"kind":"a"}}');
const envelope = parsed as Partial<Envelope>;
(parsed as { module: { kind: string } }).module = { kind: "b" };
console.log(envelope.module);
