// A generic-interface spread call on a plain array: the runtime's prepared
// method is NULL for arrays (full method dispatch), and the spread call must
// fall back to that dispatch. Node throws the member-missing TypeError,
// which the try/catch observes instead of the process aborting.
export {};
declare global {
  interface Array<T> {
    frob<U>(x: U): U;
  }
}
const arr: number[] = [1, 2];
const args: [number] = [5];
try {
  console.log(arr.frob(...args));
} catch (e: any) {
  console.log(e.name, e.message);
}
