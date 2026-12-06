// @exit: 1
// Even a side-effect import of a JSON module needs the attribute; without
// it the load fails with ERR_IMPORT_ATTRIBUTE_MISSING and nothing runs.
import "./data.json";

console.log("never");
