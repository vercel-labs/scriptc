// The declaration beside a JavaScript module re-exports an unresolved
// namespace (`import * as z from "./other.js"` with no `other.js`), and the
// JavaScript exports the name itself. Node reads the JavaScript's export, so
// each import of it, named, default, or a namespace member, compiles to that
// export instead of refusing the alias.
import { z } from "./lib.js";
import fallback from "./lib.js";
import * as lib from "./lib.js";

export const result = z.string();
console.log(result);
console.log(fallback.string());
console.log(lib.z.string());
