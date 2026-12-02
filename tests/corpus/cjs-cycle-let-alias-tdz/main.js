'use strict';
// The cycle binding is a `let` require alias read by an exported function the
// cycle calls before the declaration runs: Node throws the binding's TDZ
// ReferenceError, the caller catches it, and the same binding answers the
// module object afterwards.
const a = require("./a.js");
console.log("after", typeof a.read(), a.read().value);
