// @exit: 1
// An empty attribute set does not carry `type: "json"`: Node refuses the
// JSON load (ERR_IMPORT_ATTRIBUTE_MISSING).
import {} from "./data.json" with {};

console.log("never");
