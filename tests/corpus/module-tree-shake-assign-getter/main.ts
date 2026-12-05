// The dead module copies a source object whose getter performs setup.
// Object.assign reads that getter, so Node runs it when the barrel loads the
// module.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.label);
