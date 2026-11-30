// An esbuild star re-export of a module whose exports object the Node
// export scanner cannot read (`module.exports = { enforceAuth: "strict" }`:
// the scanner stops at the string value). Node's re-export helper copies
// the running object, so those members must reach the consumer even though
// the scanner names none of them.
'use strict';
const kit = require("stenforce-kit");
console.log(kit.local, kit.enforceAuth, kit.limit);
