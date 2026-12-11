// An unchecked JavaScript subclass inherits from a base reached through an
// imported alias. Wrapping the method on the instance through a
// callable-property interface that also requires a subclass-only field must
// replace the base method for a base-typed call, as it does under Node.
import { Base as B } from "./base.js";

class Sub extends B {
  constructor() {
    super();
    this.tag = "sub";
  }
}

/**
 * @param {{ greet: () => string, tag: string }} target
 */
function install(target) {
  target.greet = () => "wrapper";
}

const sub = new Sub();
install(sub);
const asBase = sub;
console.log(asBase.greet());
console.log(asBase instanceof B);
