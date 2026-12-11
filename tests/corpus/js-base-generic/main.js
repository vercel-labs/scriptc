// The superclass is a generic base class with a default type argument; the
// subclass is unchecked JavaScript and the wrapper is installed on an instance.
import { Base } from "./base.js";

class Sub extends Base {
  constructor() {
    super("v");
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
console.log(asBase instanceof Base);
