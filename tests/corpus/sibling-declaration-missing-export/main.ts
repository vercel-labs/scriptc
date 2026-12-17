// @exit: 1
// The declaration beside a copied dependency names a value its JavaScript
// never exports: Node's linker refuses the import before any module runs,
// and the compiled program must fail the same way.
import { make } from "./deps/d1-slider.js";

console.log(typeof make);
