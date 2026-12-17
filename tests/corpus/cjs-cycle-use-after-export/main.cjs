// The class is initialized and exported BEFORE the cycle's require, so the
// dependency's top-level use of it runs after the export settled: Node runs
// the program (no output, exit 0), and the compiled program matches.
class Main {
  constructor() {
    this.ok = true;
  }
}
module.exports = Main;
const dep = require("./dep.cjs");
console.log("main", typeof dep, dep);
