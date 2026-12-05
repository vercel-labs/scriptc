// The dead module aliases the shared object and writes a field. Node evaluates
// it through the barrel, so the write is visible to the program.

import { shared, used } from "fixturepkg";

console.log(used());
console.log(shared.touched === true);
