// `c["value"]++` on a class accessor whose instance carries an own accessor:
// Node's [[Get]]/[[Set]] consult the own descriptor first, so the guarded
// getter and setter run instead of the class's prototype pair.
class Counter {
  private _n = 0;
  get value(): number { return this._n; }
  set value(v: number) { this._n = v; }
  snapshot(): number { return this._n; }
}
const plain = new Counter();
plain["value"]++;
console.log("plain=" + plain.snapshot() + " read=" + plain.value);

const guarded = new Counter();
let gets = 0;
let sets = 0;
Object.defineProperty(guarded, "value", {
  configurable: true,
  get() { gets++; return 40; },
  set(v: number) { sets++; this._n = v + 100; },
});
guarded["value"]++;
console.log("post=" + guarded.snapshot() + " gets=" + gets + " sets=" + sets);
guarded["value"]--;
console.log("dec=" + guarded.snapshot() + " gets=" + gets + " sets=" + sets);
