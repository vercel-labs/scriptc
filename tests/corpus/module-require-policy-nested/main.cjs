/* A policy installed through the computed key answers BOTH requires of a
 * nested call: the outer util require and the fs require inside its
 * argument. Node's require delegates to the installed member when the call
 * runs, so the policy's own members answer. */
const path = require("node:path");
const target = path.join(__dirname, "data.txt");

module["require"] = (id) => ({
  format: (fmt, value) => `policy:${id}:${String(value).slice(0, 11)}`,
  readFileSync: () => `policy:${id}`,
});

console.log(
  "nested",
  module.require("util").format("%s", module.require("fs").readFileSync(target, "utf8")),
);
