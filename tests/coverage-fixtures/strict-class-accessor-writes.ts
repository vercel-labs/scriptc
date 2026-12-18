// Accessor property writes on typed classes, for the --strict static-tier
// check: every form below must lower statically, with no SC61xx hint and no
// dynamic statement.
class Counter {
  #value = 0;
  get value(): number {
    return this.#value;
  }
  set value(next: number) {
    this.#value = next;
  }
  bump(by: number): number {
    this.value += by;
    this.value++;
    return this.value;
  }
}

class Base {
  #stored = 0;
  get stored(): number {
    return this.#stored;
  }
  set stored(next: number) {
    this.#stored = next;
  }
}

class Derived extends Base {}

class Settings {
  static #level = 0;
  static get level(): number {
    return Settings.#level;
  }
  static set level(next: number) {
    Settings.#level = next;
  }
  static raise(by: number): number {
    this.level += by;
    return this.level;
  }
}

const counter = new Counter();
counter.value = 1;
counter.value += 2;
counter.value++;
const assigned = (counter.value = 4);
counter["value"] = 5;
counter["value"] += 1;
console.log(assigned, counter.value, counter.bump(2));

const derived = new Derived();
derived.stored = 7;
derived.stored += 3;
const baseView: Base = derived;
baseView.stored++;
console.log(derived.stored);

Settings.level = 2;
Settings.level += 3;
Settings.level++;
console.log(Settings.raise(4), Settings.level);

class SharedRoot {
  static base = 1;
  static get level(): number {
    return this.base;
  }
  static set level(next: number) {
    this.base = next;
  }
}
class SharedChild extends SharedRoot {
  static base = 10;
}
SharedChild.level += 1;
SharedChild.level++;
console.log(SharedChild.level, SharedRoot.level);

class UnionAccessor {
  #p = 0;
  get p(): number {
    return this.#p;
  }
  set p(next: number) {
    this.#p = next;
  }
}

class UnionField {
  p = 10;
}

function pickUnion(field: boolean): UnionAccessor | UnionField {
  return field ? new UnionField() : new UnionAccessor();
}

const unionAccessor = pickUnion(false);
unionAccessor.p = 1;
unionAccessor.p += 2;
unionAccessor.p++;
const unionField = pickUnion(true);
unionField.p = 3;
unionField.p += 4;
console.log((unionAccessor as UnionAccessor).p, (unionField as UnionField).p);
