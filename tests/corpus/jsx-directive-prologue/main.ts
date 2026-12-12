// @tsc-jsx
// A directive prologue written without semicolons: the automatic runtime's
// imports go after the directives and must not run into the literal, which
// would make the file invalid and stop the first statement being a directive.
import { render } from "./render.js";
import { clientPage } from "./page.js";
import { strictPage } from "./strict.js";

console.log(render(clientPage()));
console.log(render(strictPage()));
