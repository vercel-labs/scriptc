// The barrel was processed for the names the program reads first; a package
// module that becomes live later reads one more name from the same barrel.
// Node evaluates the module supplying that name.

import { a, mid } from "fixturepkg";

console.log(a(), mid());
