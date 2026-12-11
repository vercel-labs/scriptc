// A dependency a compiled package requires inside a function: the module
// graph holds no edge, but the package declares it, so the build compiles it
// and the call answers what Node answers (transitively, pkg-b -> pkg-c).
import { call } from "pkg-a";

console.log(call());
