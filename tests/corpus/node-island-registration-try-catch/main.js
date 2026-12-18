// @requires-libnode
// A user-written try/catch sits right before the class: the registration
// must go where the module's own statements run, after the class, never
// into the try or its handler (which would not run on the normal path).
console.log("cache", typeof require.cache);
const mod = require("./mod.js");
console.log("made", mod.made.v, mod.made instanceof mod.A);
