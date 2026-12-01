/* `module.require` in statement position is the same load as the bare
 * require: an asynchronous ES module graph throws Node's catchable
 * ERR_REQUIRE_ASYNC_MODULE at the call, and a synchronous graph loads. */
try {
  module.require("./tla.mjs");
  console.log("loaded");
} catch (error) {
  console.log(error.name, error.code, error.message);
}
module.require("./plain.mjs");
console.log("plain loaded");
