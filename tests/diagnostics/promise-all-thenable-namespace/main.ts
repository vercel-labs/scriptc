// `Promise.all([namespace])` where the namespace exports a callable `then`
// typed `object`: the checker types the element by the namespace (a `then:
// object` export reads as non-thenable), so the fulfilled value Node
// produces — the then's `"adopted"` string, see mod.js — has no slot in
// the declared tuple. The shape is refused by name instead of lowering
// wrongly.
async function g(): Promise<void> {
  const ns = await import("./mod-object.js");
  const [value] = await Promise.all([ns]);
  console.log(typeof value, String(value));
}

async function f(): Promise<void> {
  const ns = await import("./mod.js");
  const [value] = await Promise.all([ns]);
  console.log(typeof value, String(value));
}
f().then(() => console.log("done"));
g().then(() => console.log("done"));
