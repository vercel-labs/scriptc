/* A file that replaces the module object's own `require` calls its own
 * function: the bindings a destructured pattern or a member read takes out
 * of that call hold the replacement's members, never the builtin's. */
const loader = (id) => ({
  readFileSync: (p) => `policy:${id}:${p}`,
  inspect: (v) => `policy-inspect:${v}`,
});
module["require"] = loader;

const { readFileSync } = module.require("fs");
console.log(readFileSync("x"));

const fs = module.require("fs");
console.log(fs.readFileSync("y"));

const inspect = module.require("util").inspect;
console.log(inspect("z"));

// Node's require function delegates to the module object's own require, so
// the bare global reaches the replacement too.
const bareFs = require("fs");
console.log(bareFs.readFileSync("w"));
const { readFileSync: bareRead } = require("fs");
console.log(bareRead("v"));
const bareInspect = require("util").inspect;
console.log(bareInspect("u"));

// A handler declared BEFORE the policy, invoked after it: Node's require
// delegates to module.require when the call runs, so the policy answers it.
// Source position says nothing about when a function body runs.
function installed() {
  return module.require("fs").readFileSync("/etc/hostname");
}
module["require"] = loader;
console.log(installed("fs"));
