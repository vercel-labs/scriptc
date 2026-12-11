// @exit: 1
// The attribute value is matched exactly: "JSON" is not "json", so Node
// refuses it (ERR_IMPORT_ATTRIBUTE_UNSUPPORTED).
import {} from "./data.json" with { type: "JSON" };

console.log("never");
