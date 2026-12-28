// A checked-JavaScript generic class that extends another generic class
// through `@extends` and creates its own fields in its constructor. Each
// instantiation extends an instantiation of the base, so its layout starts
// with the base's fields for those type arguments, then its own.

/** @template T */
class Box {
  /** @param {T} value */
  constructor(value) {
    /** @type {T} */
    this._value = value;
  }

  /** @returns {T} */
  get value() {
    return this._value;
  }

  /** @param {T} value */
  _assign(value) {
    this._value = value;
  }
}

/**
 * @template T
 * @extends {Box<T>}
 */
class Lazy extends Box {
  /**
   * @param {T} initial
   * @param {() => T} fn
   */
  constructor(initial, fn) {
    super(initial);
    this._fn = fn;
    this._stale = true;
    this._reads = 0;
  }

  /** @returns {T} */
  get value() {
    this._reads++;
    if (this._stale) {
      this._assign(this._fn());
      this._stale = false;
    }
    return this._value;
  }

  mark() {
    this._note = "marked " + this._reads;
    return this._note;
  }
}

/**
 * @template T
 * @extends {Lazy<T>}
 */
class Named extends Lazy {
  /**
   * @param {string} name
   * @param {T} initial
   * @param {() => T} fn
   */
  constructor(name, initial, fn) {
    super(initial, fn);
    this.name = name;
  }
}

const n = new Lazy(0, () => 41 + 1);
const s = new Lazy("", () => "a" + "b");
console.log(n._stale, s._stale, Object.keys(n).join());
console.log(n.value, s.value, n.value, n._reads, s._reads);
console.log(n._stale, s._stale, n.mark(), s.mark());

/** @type {Box<number>} */
const asBase = n;
console.log(asBase.value, n instanceof Box, s instanceof Lazy);

const named = new Named("list", [0], () => [1, 2, 3]);
console.log(named.name, named.value.length, named._stale, named instanceof Box);
console.log(JSON.stringify(named));
