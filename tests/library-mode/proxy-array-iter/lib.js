// A library that can create a proxy installs scr_dyn_proxy_ops.c's table from
// its initializer, and one that iterates an untyped array by index steps
// through scr_dyn_array_iter.c. The archive must carry both units or an
// embedder's link fails on their symbols.
export function proxiedSum() {
  const values = JSON.parse("[1, 2, 3, 4]");
  const scaled = new Proxy(
    { scale: 2 },
    {
      get(target, key) {
        return target[key] + 1;
      },
    },
  );
  let sum = 0;
  for (const value of values) sum += value;
  return Number(sum * scaled.scale);
}
