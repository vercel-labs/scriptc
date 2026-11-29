// The dead module reaches the shared object through a container it builds
// itself. Node runs the write when the barrel loads the module, so the
// program sees it.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.flag);
