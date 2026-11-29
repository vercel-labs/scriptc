// Node's `require` delegates to `module.require` when it runs, and a program
// replaces it by assigning the member: `module.require = f`. The assignment
// stores an own member on the module object, and every later require — the
// member call and the bare global alike — answers with it.
module.require = (id) => ({ marker: `policy:${id}` });
console.log("dot", module.require("fs").marker, require("fs").marker);

const second = (id) => ({ marker: `second:${id}` });
console.log("value", (module.require = second) === second);
console.log("last", module.require("fs").marker);

// A write inside a function is installed when the function runs, so a site
// that may run before the call answers the loader then and the replacement
// after — the dispatch Node's delegation performs at call time.
function install() {
  module.require = (id) => ({ marker: `installed:${id}` });
}
console.log("pre", typeof module.require);
const earlier = module.require;
install();
console.log("post", typeof module.require, module.require === earlier, module.require("fs").marker);

// A member that is not a function answers the call's own TypeError.
const saved = module.require;
module.require = 5;
try {
  module.require("fs");
} catch (error) {
  console.log("nonfunction", error.name, JSON.stringify(error.message));
}
module.require = saved;
console.log("restored", module.require("fs").marker);
