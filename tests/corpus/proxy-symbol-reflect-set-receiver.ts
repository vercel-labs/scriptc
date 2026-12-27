// Reflect.set with a symbol key and a receiver Proxy whose descriptor trap
// refuses the write: OrdinarySetWithOwnDescriptor asks the receiver's
// [[GetOwnProperty]] first, for symbol keys too, so the trap runs and its
// exception reaches the caller (Node). The write must not slip through to a
// trapless target.
const target: any = {};
let trapCalls = 0;
const handler: any = {
  getOwnPropertyDescriptor(_t: any, _k: any): any {
    trapCalls++;
    throw new Error("descriptor refused");
  },
};
const receiver = new Proxy({}, handler);
const sym = Symbol("s");
let threw = false;
try {
  Reflect.set(target, sym, 1, receiver);
} catch (error) {
  threw = true;
  console.log("error=" + (error as Error).message);
}
console.log("threw=" + threw + " trapCalls=" + trapCalls + " targetHas=" + (sym in target));
