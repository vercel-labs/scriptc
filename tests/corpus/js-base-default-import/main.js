// The superclass is a default import binding.
import Base from "./base.js";

class Sub extends Base {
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
console.log(asBase instanceof Base);
