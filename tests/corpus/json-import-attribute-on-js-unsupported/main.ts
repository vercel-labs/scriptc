// @exit: 1
// A JavaScript module accepts no import attributes at all: `type: "css"` is
// ERR_IMPORT_ATTRIBUTE_UNSUPPORTED at load.
import { value } from "./other.js" with { type: "css" };

console.log(value);
