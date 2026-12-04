// A method call on the tail of a chain guarded by an optional call evaluates
// the holder and the callee selection exactly once: the function that was
// tested is the function that runs. `validators[i++]?.(x)` advances `i`
// once, so the present call reaches the validator it selected.
let i = 0;
const validators: any[] = [
  (x: number) => ({ check: () => `v0:${x}` }),
  (x: number) => ({ check: () => `v1:${x}` }),
];

const present = validators[i++]?.(7).check();
console.log(present, i);

// An absent selection short-circuits the whole tail: the call, its arguments
// and the member read above it never run, and `i` still advances once.
const absent = validators[i++]?.(8).check() ?? "missing";
console.log(absent, i);

// A getter selection is read once, and the value it answered is the function
// that is called.
let reads = 0;
const table: Record<string, ((x: number) => { check(): string }) | undefined> = {
  pick: (x) => ({ check: () => `pick:${x}` }),
};
const holder = {
  get picked(): ((x: number) => { check(): string }) | undefined {
    reads++;
    return table.pick;
  },
};
console.log(holder.picked?.(9).check(), reads);
