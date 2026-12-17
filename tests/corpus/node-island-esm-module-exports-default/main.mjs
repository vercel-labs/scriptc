// @requires-libnode
// An ES module imports an ES module island package whose namespace also
// exports the literal name 'module.exports'. Node's require(esm) answers
// that export in place of the namespace, so the compiled ESM importer must
// load the island with import() to see the default export.
import shout from "islpkg";
import * as ns from "islpkg";

console.log("default:", typeof shout, shout("hi"));
console.log("namespace:", typeof ns["module.exports"], ns["module.exports"] === shout);
