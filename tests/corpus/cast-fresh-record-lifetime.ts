// A cast of a fresh dynamic value builds the typed record its reads branch
// on. The record and the members it holds are released when the
// declaration's scope ends: under SCRIPTC_SAN=1 a leaked slot surfaces at
// exit, so the loop keeps the lifetime honest on every call.
interface Envelope {
  module: { kind: string; payload: string };
}
function moduleKind(text: string): string {
  const env = JSON.parse(text) as Partial<Envelope>;
  const module = env.module;
  return module === undefined ? "missing" : module.kind;
}
let last = "";
for (let i = 0; i < 5000; i++) last = moduleKind('{"module":{"kind":"x","payload":"p"}}');
console.log(last);
