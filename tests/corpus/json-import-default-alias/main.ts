// `default` is the JSON module's one export, so importing it by name is the
// same module as the plain default import: the document bakes and every
// field read matches Node.
import { default as doc } from "./data.json" with { type: "json" };

console.log(doc.name, doc.items.length, doc.items[1]);
