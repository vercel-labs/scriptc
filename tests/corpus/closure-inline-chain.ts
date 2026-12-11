// A chain of module-level arrow closures, each calling the previous one
// twice: emitted code must stay linear in the chain's length rather than
// doubling per layer (backend/llvm/inline-budget.ts). The values are small
// so the only thing exercised is the closure chain itself.
const f0 = (x: number) => x + 1;
const f1 = (x: number) => f0(x) + f0(x);
const f2 = (x: number) => f1(x) + f1(x);
const f3 = (x: number) => f2(x) + f2(x);
const f4 = (x: number) => f3(x) + f3(x);
const f5 = (x: number) => f4(x) + f4(x);
const f6 = (x: number) => f5(x) + f5(x);

console.log(f6(1));
console.log(f3(10));
console.log(f0(41));
