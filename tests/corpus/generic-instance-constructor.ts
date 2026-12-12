// A generic class's instances answer `constructor` with the class itself:
// every instantiation of one generic class is one class object in JavaScript.
class Box<T> {
  static made = 0;
  v: T;

  constructor(v: T) {
    this.v = v;
    Box.made = Box.made + 1;
  }

  fromFamily(): boolean {
    return this.constructor === Box;
  }

  static describe(): string {
    return `made=${Box.made}`;
  }
}

class SubBox extends Box<number> {
  constructor(v: number) {
    super(v);
  }
}

const b = new Box(1);
console.log(b.constructor === Box, b.constructor.name, b.fromFamily());
const s = new Box("x");
console.log(s.constructor === Box, Box.made);

const sub = new SubBox(2);
console.log(sub.constructor === SubBox, sub.constructor.name, sub.fromFamily(), Box.made);

console.log((b.constructor as typeof Box).made, (b.constructor as typeof Box).describe());
const maker = b.constructor as typeof Box;
console.log(maker === Box, maker.name);

let anyMaker: any = b.constructor;
const made = new anyMaker("hi");
console.log(made.v, made instanceof Box, made.fromFamily(), Box.made);
const madeNumber = new anyMaker(7);
console.log(madeNumber.v, madeNumber instanceof Box, s.v, b.v, Box.made);

class PlainBox {
  value = 1;
}
let plainMaker: any = b.constructor;
plainMaker = PlainBox;
console.log(new plainMaker().value);
