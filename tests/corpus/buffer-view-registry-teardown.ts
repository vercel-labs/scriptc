// The mutable-buffer views registry is armed by any WebAssembly mention.
// Its dispose observer used to unlink a freed view by scanning the owner's
// whole view list, so dropping N subarray views in creation order (the
// prepend-built list's tail first) was O(N^2). This pins the registry-backed
// lengths and offsets across view churn, shrink, growth, out-of-bounds and
// detach — and drops a large batch at the end. The linear shape itself is
// bounded in tests/harness/buffer-view-teardown-linear.test.ts.
const wasm = typeof WebAssembly;

// Views are released from the array's first slot onward, so each drop scans
// the tail of the owner's list.
function churn(owner: Uint8Array, n: number): number {
  const views: Uint8Array[] = [];
  for (let i = 0; i < n; i++) views.push(owner.subarray(i, i + 1));
  return views.length;
}

const owner = new Uint8Array(new ArrayBuffer(1 << 20));
const dropped = churn(owner, 20000);
console.log("dropped", dropped, wasm);

// Every view over a resizable buffer follows it, and a fixed view past a
// shrink reads as out of bounds (length 0, byteOffset 0) as in Node.
const rab = new ArrayBuffer(8, { maxByteLength: 64 });
const tracking = new Uint8Array(rab);
const fixed = new Uint8Array(rab, 2, 2);
console.log("constructed", rab.byteLength, rab.maxByteLength, tracking.length, fixed.length, fixed.byteOffset);
churn(new Uint8Array(rab), 4);
rab.resize(4);
console.log("shrunk", tracking.length, fixed.length, fixed.byteOffset, fixed[0]);
rab.resize(64);
console.log("grown", tracking.length, fixed.length, fixed.byteOffset);
rab.resize(2);
console.log("past", tracking.length, fixed.length, fixed.byteOffset);

// A view added after every earlier one was dropped still links correctly.
const late = tracking.subarray(0, 1);
console.log("late", late.length, late.byteOffset);

// Detaching the owner through transfer leaves both views unusable.
const moved = rab.transfer();
console.log("transferred", rab.byteLength, moved.byteLength, tracking.length, fixed.length, tracking.byteOffset);
