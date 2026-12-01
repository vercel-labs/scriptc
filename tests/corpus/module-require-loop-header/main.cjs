/* A loop HEADER runs on every pass: a require in the test or update
 * expression answers with the replacement the previous pass installed, and
 * with the loader before any replacement exists. */
let pass = 0;
const types = [];
while (pass < 2 && (types.push(typeof require("node:fs").readFileSync), true)) {
  pass += 1;
  module["require"] = () => ({ marker: "policy" });
}
console.log("header", types.join(","));
