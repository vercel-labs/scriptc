// @exit: 1
// `type: "json"` on a builtin module is
// ERR_IMPORT_ATTRIBUTE_TYPE_INCOMPATIBLE at load, named by its node:
// spelling.
import {} from "node:fs" with { type: "json" };

console.log("never");
