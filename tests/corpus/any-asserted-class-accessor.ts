// A member write through an `as any` class instance runs the accessor: the
// setter receives the value and the getter observes it, inherited and
// computed spellings alike.
class Base {
  protected _value = 0;
  get value(): number {
    return this._value;
  }
  set value(next: number) {
    this._value = next * 2;
  }
}

class Derived extends Base {}

const derived = new Derived();
(derived as any).value = 3;
console.log("inherited", derived.value);
(derived as any)["value"] = 4;
console.log("keyed", derived.value);

class SetterOnly {
  seen: string[] = [];
  set only(next: string) {
    this.seen.push(next);
  }
}

const setter = new SetterOnly();
(setter as any).only = "x";
console.log("setter", setter.seen.join(","));

// A declared field keeps its slot and an undeclared member still lands as an
// own property.
class Plain {
  size = 1;
}
const plain = new Plain();
(plain as any).size = 2;
(plain as any).extra = "e";
console.log("plain", plain.size, (plain as any).extra, Object.keys(plain).join(","));
