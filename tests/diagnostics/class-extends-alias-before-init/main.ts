// An entity import alias is assigned where its statement runs (the
// TypeScript transform emits `var Alias = Space`), so a class declared above
// the alias reads an uninitialized binding: Node throws a TypeError at the
// class statement. The static heritage adoption would silently skip that,
// so the build refuses instead — the alias has to precede the class.
namespace Space {
  export class Base {
    tag = "base";
  }
}

class Sub extends Alias["Base"] {}

const sub = new Sub();
console.log("ok", sub instanceof Space.Base, sub.tag);

import Alias = Space;
