// A multi-step method tail behind an optional call evaluates its computed
// key INSIDE the callee guard: an absent callee short-circuits the whole
// tail, so the key never runs, and a present callee runs it exactly once.
let keys = 0;
const key = () => {
  keys++;
  return "k";
};

/** @type {{ f?: () => ({ p: Record<string, number> }) }} */
const absent = {};
console.log(absent.f?.().p[key()], keys);

/** @type {{ f?: () => ({ p: Record<string, number> }) }} */
const present = { f: () => ({ p: { k: 7 } }) };
console.log(present.f?.().p[key()], keys);

// The same when the guard sits on the callee member rather than on the
// call.
class Holder {
  /** @returns {{ p: Record<string, number> }} */
  m() {
    return { p: { k: 9 } };
  }
}
/** @type {Holder | undefined} */
let h = new Holder();
console.log(h?.m().p[key()], keys);
h = undefined;
console.log(h?.m().p[key()], keys);
