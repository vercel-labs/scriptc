'use strict';
const a = require("./a.js");
exports.field = "field";
exports.fn = () => "called";
try {
  console.log("cb", a.cb());
} catch (error) {
  console.log("cb threw", error.name);
}
try {
  console.log("call", a.call());
} catch (error) {
  console.log("call threw", error.name);
}
try {
  console.log("plain", a.plain());
} catch (error) {
  console.log("plain threw", error.name);
}

