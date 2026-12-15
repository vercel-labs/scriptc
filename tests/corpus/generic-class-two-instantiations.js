// One generic class instantiated with two type arguments: each instance's
// constructor and methods use that instantiation's type.
/** @template T */
class Lazy {
  /** @param {() => T} fn */
  constructor(fn) {
    this._fn = fn;
    /** @type {T} */
    this._value = fn();
  }
  /** @param {T} value */
  _assign(value) {
    this._value = value;
  }
  /** @returns {T} */
  get value() {
    this._assign(this._fn());
    return this._value;
  }
}
const n = new Lazy(() => 42);
const s = new Lazy(() => "ab");
console.log(n.value, s.value);
