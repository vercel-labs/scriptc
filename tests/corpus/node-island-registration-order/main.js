// @requires-libnode
// A required CommonJS module registers its classes where its statements
// run: the module graph (require.cache here) wraps each initializer in the
// bookkeeping's tryCatch, and the island call below runs inside it, so the
// class must be constructible there.
console.log("cache", typeof require.cache);
const mod = require("./mod.js");
console.log("made", mod.made.v, mod.made instanceof mod.A);
