// Atomics.waitAsync's result type maps (its arms are declaration-file type
// literals with a literal-union field), but the call has no lowering yet:
// the lowering's refusal is the only diagnostic.
const view = new Int32Array(4);
const waited = Atomics.waitAsync(view, 0, 0, 1);
