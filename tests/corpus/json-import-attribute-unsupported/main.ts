// @exit: 1
// Node accepts exactly one import attribute on a JSON module. Any other,
// here a wrong `type` value, is ERR_IMPORT_ATTRIBUTE_UNSUPPORTED at load:
// exit 1, no output.
import doc from "./data.json" with { type: "css" };

console.log(doc.name);
