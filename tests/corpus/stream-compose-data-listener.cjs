// stream.compose's terminal data listener is the compose unit's fire
// function, called through the fixed3 thunk.
const { Readable, Transform, compose } = require("node:stream");

const src = Readable.from(["ab", "cd"]);
const upper = new Transform({
  transform(chunk, _encoding, callback) {
    callback(null, Buffer.from(chunk.toString().toUpperCase()));
  },
});
const out = compose(src, upper);
let text = "";
out.on("data", (chunk) => {
  text += chunk.toString();
});
out.on("end", () => {
  console.log("compose", text);
});
