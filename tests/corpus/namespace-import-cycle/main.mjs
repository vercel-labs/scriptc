// An import cycle whose namespace import is used only through member reads.
// The lowering answers each `b.name` from the exporter's own binding, so the
// namespace object is never materialized and the cycle initializes exactly
// as Node does.
import { viaB } from "./a.mjs";

console.log(viaB());
