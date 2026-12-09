// A JavaScript-implemented generic function (es-toolkit's partial shape): the
// implementation's parameter list is a JavaScript rest parameter, so the
// checker's type for the value merges the declared generic signature with the
// inferred implementation result (a JavaScript closure with a rest parameter
// and its prototype). The module writes `partial.placeholder` at init and the
// program calls the returned closure; both must compile natively and match
// Node.
import { partial } from "partial-kit";

function add(a, b) {
  return a + b;
}
const addOne = partial(add, 1);
console.log(addOne(2), typeof partial.placeholder, String(partial.placeholder).slice(0, 7));
const forward = partial(console.log, "[f]");
forward("one", "two");
