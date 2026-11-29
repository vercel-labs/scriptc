/* The module object's own `require` is read when the CALL runs, so a site
 * that may run before the program installs its replacement answers with the
 * builtin loader then and with the replacement afterwards — the live
 * dispatch Node performs when `require` delegates to `module.require`. */
const path = require("node:path");

function handler() {
  return module.require("fs").readFileSync(path.join(__dirname, "data.txt"), "utf8");
}

let before = handler();
module["require"] = (id) => ({ readFileSync: () => `policy:${id}:first` });
let after = handler();
console.log("handler", JSON.stringify(before), after);

const holder = {
  read() {
    return module.require("fs").readFileSync(path.join(__dirname, "data.txt"), "utf8");
  },
};
console.log("method", holder.read());

module["require"] = (id) => ({ readFileSync: () => `policy:${id}:second` });
console.log("second", module.require("fs").readFileSync("/x"));

// A statement inside a loop runs MORE THAN ONCE: the write after the require
// in the body is installed by the previous iteration, so the second pass
// must answer with it.
const passes = [];
for (let i = 0; i < 2; i++) {
  const value = module.require("fs").readFileSync(path.join(__dirname, "data.txt"), "utf8");
  passes.push(String(value).trim());
  module["require"] = (id) => ({ readFileSync: () => `policy${i}:${id}` });
}
console.log("loop", passes.join("|"));

// A generator body resumes at its callers' positions, like any function.
function* reader() {
  yield module.require("fs").readFileSync("/gen-one");
  yield module.require("fs").readFileSync("/gen-two");
}
const resumed = reader();
console.log("gen", resumed.next().value, resumed.next().value, resumed.next().done);

// The bare require global delegates to the member too: a replacement
// installed AFTER the loop does not reach the loop's earlier passes.
const earlyTypes = [];
for (let i = 0; i < 2; i += 1) earlyTypes.push(typeof require("node:fs").readFileSync);
module["require"] = () => ({ marker: "policy" });
console.log("bare loop", earlyTypes.join(","));
