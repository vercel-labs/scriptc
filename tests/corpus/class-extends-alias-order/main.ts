// @transform-types
// A class extending a member of an entity import alias (`extends
// Alias["Base"]`): the alias is a var assigned at its statement, declared
// before the class here, so the heritage reads the namespace the class was
// registered on.
namespace Space {
  export class Base {
    tag = "base";
  }
}

import Alias = Space;

class Sub extends Alias["Base"] {
  extra(): string {
    return this.tag + "-sub";
  }
}

const sub = new Sub();
console.log("ok", sub instanceof Space.Base, sub.extra());
