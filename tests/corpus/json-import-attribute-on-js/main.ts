// @exit: 1
// `with { type: "json" }` on a module that is not JSON is
// ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE at load: exit 1, no output. The
// target is a JavaScript module, whose format Node validates.
import { value } from "./other.js" with { type: "json" };

console.log(value);
