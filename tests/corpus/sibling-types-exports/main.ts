// A package whose "exports" map names no types condition. Its declarations
// sit beside the runtime file (index.d.ts beside index.mjs) and the runtime
// file is what compiles statically.
import { label, scale } from "sibling-types-pkg";

console.log(label(4), scale(5));
