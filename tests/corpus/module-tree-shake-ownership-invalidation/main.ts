// The dead module fills a fresh container, then replaces one of its members
// with the shared object and writes through that member. Node runs the write
// on the shared object when the barrel loads the module.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.flag);
