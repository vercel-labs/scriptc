var useJson = true;

if (useJson) {
  module.exports = require("./json.cjs");
} else {
  module.exports = require("./text.cjs");
}
