// `await ns` where the namespace's `then` export is callable at run time but
// typed `object` (or `Object`, the global interface): Node adopts the
// thenable, so the awaited value is the then's resolution, not the
// namespace. No promise lowering represents that result in the declared
// type, so both shapes refuse by name instead of resolving with the
// namespace and trapping later.
async function f(): Promise<string> {
  const ns = await import("./mod.js");
  const value: unknown = await ns;
  return String(value);
}

async function g(): Promise<string> {
  const ns = await import("./mod-object.js");
  const value: unknown = await ns;
  return String(value);
}

f().then((v) => console.log(v));
g().then((v) => console.log(v));
