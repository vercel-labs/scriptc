// @exit: 1
// `type: "json"` on a JavaScript module is
// ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE at load.
import {} from "./other.js" with { type: "json" };

console.log("never");
