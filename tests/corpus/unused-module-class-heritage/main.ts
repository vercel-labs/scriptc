// A class from an "unused" module is used through a subclass: its module
// initializer must stay (it sets `counter`), even though the barrel only
// re-exports the subclass.
import { Derived } from "./barrel.ts";

console.log(new Derived().twice());
