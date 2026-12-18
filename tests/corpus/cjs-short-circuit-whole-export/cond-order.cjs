"use strict";
// Every element of the comma list runs in source order around the write.
const steps = [];
function note(step) {
  steps.push(step);
  return true;
}
note("before") &&
  (steps.push("left"),
  (module.exports = function () {
    return steps.join(",");
  }),
  steps.push("right"));
module.exports.marker = 1;
