// @exit: 1
// A repeated attribute key is a SyntaxError of the import-attributes
// grammar, raised before any module loads.
import {} from "./data.json" with { type: "json", type: "json" };

console.log("never");
