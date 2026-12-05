'use strict';
// A prefix arrow that names a class declared later does not read a
// module-scope Symbol() binding early: the class definition, and the
// computed key of its field, run after the const initializes. The field
// keeps one layout slot per class and one value per instance, and a
// subclass may key its own field by the same symbol.
const seen = new Set();
const isBuilder = (u) => u instanceof Builder;
const moved = Symbol("scriptc.test.moved");

class Builder {
  [moved] = 0;
  constructor(n) {
    this.n = n;
  }
  move(delta) {
    this[moved] += delta;
    return this;
  }
}

class Child extends Builder {
  [moved] = 10;
}

const a = new Builder(1);
a.move(2);
const b = new Child(2);
b.move(3);
seen.add(a).add(b);
console.log(isBuilder(a), isBuilder({}), isBuilder(b), seen.size);
console.log(a.n, a[moved], b.n, b[moved]);
console.log(Object.keys(a).join(','));
