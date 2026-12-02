// A package whose "exports" map names no types condition. Its declarations
// sit beside the runtime file (index.d.ts beside index.mjs) and the runtime
// file is what compiles statically; an interface imported from those
// declarations types the program too.
import type { SiblingOptions } from "sibling-types-pkg";
import { label, scale } from "sibling-types-pkg";

const options: SiblingOptions = { size: 4 };
console.log(label(options.size), scale(5));
