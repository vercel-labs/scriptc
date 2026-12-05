// The dead module reads a property whose getter runs. Node runs the getter
// when the barrel loads the module, so the shared record holds its entry.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.log.join(","));
