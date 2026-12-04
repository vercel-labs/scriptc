// @exit: 1
// A JSON module loads only with `with { type: "json" }`: Node's ESM loader
// raises ERR_IMPORT_ATTRIBUTE_MISSING before any module body runs, so the
// program exits 1 with no output.
import doc from "./data.json";

console.log(doc.name);
