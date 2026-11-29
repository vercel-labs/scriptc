// The barrel imports a module nobody reads. That module constructs a class
// whose constructor writes; Node runs it when the module evaluates.

import { used } from "fixturepkg";

console.log(used());
