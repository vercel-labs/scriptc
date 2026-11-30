// `Promise.all([await import(…), await import(…)])`: an awaited dynamic
// import is a module namespace whose type shows no `then`, so a Node
// Promise.all fulfils it as itself and the destructured namespaces come
// back in array order.
async function load(): Promise<number> {
  const [{ a, twice }, { b }] = await Promise.all([
    await import("./one.js"),
    await import("./two.js"),
  ]);
  return twice(a + b);
}

load().then((value) => console.log(value));
