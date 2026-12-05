// Each dead module evaluates one shape the compiler used to treat as inert:
// object and array spread, destructuring, a builtin conversion and a coercing
// unary operator. Node runs the user code behind
// each shape when the barrel loads the module.

import { log, used } from "fixturepkg";

console.log(used());
console.log(log.join(","));
