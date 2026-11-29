// The dead module runs code through a comma expression and through a class
// expression's static block. Node evaluates both when the barrel loads the
// module, so both lines print before the used export is read.

import { used } from "fixturepkg";

console.log(used());
