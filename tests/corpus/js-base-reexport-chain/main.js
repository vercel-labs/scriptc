// The superclass is reached through a re-export chain: base.js exports Base,
// barrel.js re-exports it, main.js imports the re-exported binding.
import { Base } from "./barrel.js";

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
