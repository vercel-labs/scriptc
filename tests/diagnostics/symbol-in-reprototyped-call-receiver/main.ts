// A symbol-keyed `in` check whose receiver is a call or a property access:
// the class prototype this program replaces takes the member away, so the
// answer is a run-time fact and the check refuses (Node answers false/false).
const K = Symbol.for("k");
class C {
  [K](): string {
    return "m";
  }
}
const c = new C();
Object.setPrototypeOf(c, null);
const get = (): C => c;
const holder = { c };
console.log(K in get(), K in holder.c);
