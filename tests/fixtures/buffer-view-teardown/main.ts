// Times dropping n subarray views in creation order while the mutable-buffer
// views registry is armed by the `typeof WebAssembly` mention. The array's
// element release runs first-to-last, so each disposal removes the current
// tail of the prepend-built owner list.
const wasm = typeof WebAssembly;
function churn(owner: Uint8Array, n: number): number {
  const views: Uint8Array[] = [];
  for (let i = 0; i < n; i++) views.push(owner.subarray(i, i + 1));
  return views.length;
}
for (const n of [50000, 200000]) {
  const owner = new Uint8Array(new ArrayBuffer(1 << 20));
  const start = Date.now();
  const count = churn(owner, n);
  console.log(JSON.stringify({ n, count, wasm, ms: Date.now() - start }));
}
