// A cast of a fresh dynamic value builds the typed record its reads branch
// on. The record and everything it holds are released when the
// declaration's scope ends: under SCRIPTC_SAN=1 the runtime RC audit fails
// at exit if a slot is left live, so the loop keeps the lifetime honest on
// every call.
interface Envelope {
  module: { kind: string; payload: { v: string } };
}
function moduleOf(text: string): unknown {
  const env = JSON.parse(text) as Partial<Envelope>;
  return env.module;
}
let last: unknown = null;
for (let i = 0; i < 10000; i++) last = moduleOf('{"module":{"kind":"x","payload":{"v":"p"}}}');
console.log(last === undefined ? "missing" : "ok");
