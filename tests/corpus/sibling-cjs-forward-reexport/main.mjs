// A project JavaScript module that forwards a CommonJS default import
// re-exports the name Node's linker serves; importing the module must not
// report that name missing.
import { value } from "./deps/forward.js";

console.log("loaded", import.meta.url.endsWith("main.mjs"));
