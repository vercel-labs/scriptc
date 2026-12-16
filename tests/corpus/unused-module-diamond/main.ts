// A six-level shared-import diamond: each level imports both modules of the
// next. Pruning the unused initializers must walk each module once.
import { used } from "./barrel.ts";

console.log(used());
