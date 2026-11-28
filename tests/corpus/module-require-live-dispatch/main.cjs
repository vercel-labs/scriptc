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
