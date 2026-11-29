// The dead module fills a fresh container, replaces one of its members with
// the shared object and copies a value into that member. Node writes on the
// shared object when the barrel loads the module.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.flag);
