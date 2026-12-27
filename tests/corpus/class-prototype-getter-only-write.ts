// A write through a reflected class prototype: a derived class's getter-only
// override shadows the inherited get/set pair, so [[Set]] walking the
// receiver's prototype chain refuses the assignment. Strict code (this
// module) turns that refusal into a catchable TypeError and leaves the
// instance unchanged, exactly like Node.
class Base {
  value = 0;
  get x(): number {
    return this.value;
  }
  set x(v: number) {
    this.value = v;
  }
}

class Sub extends Base {
  get x(): number {
    return this.value * 2;
  }
}

// The definition names the member on the derived class's prototype, so the
// prototype view answers the write and the getter-only override is what
// refuses it.
Object.defineProperty(Sub.prototype, "x", {
  get(this: Sub): number {
    return this.value * 2;
  },
  configurable: true,
});

class Plain extends Base {}

const sub: Base = new Sub();
try {
  sub.x = 11;
  console.log("getter-only write went through");
} catch (error) {
  console.log("getter-only write threw:", (error as Error).name);
}
console.log(sub.value, sub.x);

// A class that replaced nothing keeps the inherited pair, through a
// base-typed reference and through its own.
const plain: Base = new Plain();
plain.x = 5;
console.log(plain.value, plain.x);
const direct = new Plain();
direct.x = 6;
console.log(direct.value, direct.x);
