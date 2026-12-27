// A module re-exported by a barrel but never read costs nothing: its
// top-level `let` and the object it builds have no observable effect, so
// its initializer may be dropped (backend/unused-module-inits.ts). Node
// still evaluates it; that evaluation prints nothing, so the outputs match.
import { used } from "./barrel.ts";

console.log(used(1));
