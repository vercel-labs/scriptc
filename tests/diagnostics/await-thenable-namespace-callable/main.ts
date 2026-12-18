// `await ns` where the namespace's `then` export is typed `CallableFunction`:
// a function satisfies that interface, so Node adopts the thenable and the
// awaited value is its resolution, not the namespace. No promise lowering
// represents that result in the declared type, so the shape refuses by name.
async function f(): Promise<string> {
  const ns = await import("./mod.js");
  const value: unknown = await ns;
  return String(value);
}

f().then((v) => console.log(v));
