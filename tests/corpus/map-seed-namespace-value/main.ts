// A tuple-array seed whose value is a MODULE NAMESPACE and whose destination
// slot is `unknown`: the namespace boxes as the runtime's namespace object,
// the same value `const u: unknown = ns` builds.
async function f(): Promise<number> {
  const pairs: [string, typeof import("./mod.js")][] = [
    ["mod", await import("./mod.js")],
  ];
  const m = new Map<string, unknown>(pairs);
  console.log(m.size, m.has("mod"));
  return m.size;
}

f().then((size) => console.log("done", size));
