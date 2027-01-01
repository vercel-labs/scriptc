// A module-local name is not private storage: `buf` in mutate.ts aliases the
// buffer shared.ts exports, so filling it must stay even though mutate.ts has
// no exports. The effectful module keeps the droppable one in the program so
// the initializer strip runs at all.
import "./loader.ts";
import { first } from "./reader.ts";

console.log(first());
