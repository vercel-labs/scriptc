// @exit: 1
// A JSON module's export table holds `default` alone, so a named import of
// one of the document's own keys is Node's missing-export SyntaxError at
// instantiation: exit 1, no output. The key exists in the document, which
// is what makes the TypeScript checker accept the spelling.
import { name } from "./data.json" with { type: "json" };

console.log(name);
