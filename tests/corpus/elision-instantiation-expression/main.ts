// A generic instantiation expression (`id<number>`) is a value read of its
// binding, so import elision must keep the import. Dropping it used to make
// the compiler stop with an internal error from the elision check.
import { id } from "./a.ts";

const f = id<number>;
console.log(f(1));
