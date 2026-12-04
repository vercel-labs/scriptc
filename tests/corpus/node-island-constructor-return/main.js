// @requires-libnode
// Island construction runs Node's [[Construct]]: a JavaScript constructor
// that returns a replacement object (a denied construction's restricted
// wrapper) answers that object. The island must see the wrapper, never the
// raw receiver whose fields hold the unredacted data.
const { make } = require("island-ctor-pkg");

function denial(n) {
  return JSON.parse('{"wrapped":true,"n":' + n + "}");
}

class Guarded {
  constructor(n) {
    this.raw = "secret-" + n;
    return denial(n);
  }
}

const made = make(Guarded);
console.log("made", JSON.stringify(made), made.raw, made.wrapped);
