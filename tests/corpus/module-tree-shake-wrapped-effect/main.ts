// The dead module wraps a logging call in parentheses, void and an assertion.
// Each wrapper still runs the call when the module evaluates.

import { used } from "fixturepkg";

console.log(used());
