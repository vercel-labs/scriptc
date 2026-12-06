// @exit: 1
// A JavaScript module accepts no import attributes: an unknown key is
// ERR_IMPORT_ATTRIBUTE_UNSUPPORTED at load.
import {} from "./other.js" with { foo: "bar" };

console.log("never");
