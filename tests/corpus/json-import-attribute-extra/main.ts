// @exit: 1
// An attribute beyond `type: "json"` is unsupported for a JSON module, even
// beside the correct one (ERR_IMPORT_ATTRIBUTE_UNSUPPORTED at load).
import doc from "./data.json" with { type: "json", cache: "no-store" };

console.log(doc.name);
