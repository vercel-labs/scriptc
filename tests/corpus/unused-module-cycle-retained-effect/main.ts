// A pure module on a cycle through a retained effectful initializer: its
// loads must not be spliced into the retained module mid-cycle.
import { used } from "./barrel.ts";

console.log(used());
