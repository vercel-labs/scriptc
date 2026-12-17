// The superclass is a namespace-qualified name (`ns.Base`).
import * as ns from "./base.js";

class Sub extends ns.Base {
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
console.log(asBase instanceof ns.Base);
