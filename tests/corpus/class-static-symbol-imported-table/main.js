// An imported shorthand member of a static Symbol table still names the
// exporter's stable symbol when a subclass uses the nested table spelling.
import { key } from "./key.js";
class Base {
  static Symbol = { key };
  [key] = void 0;
}
class Sub extends Base {
  [Base.Symbol.key] = void 0;
}
const value = new Sub();
console.log(value[key], value[Base.Symbol.key]);
