// A wrapped readable's data flow installs the wrap unit's fire function
// through the same fixed3 thunk.
const { Readable } = require("node:stream");

const src = new Readable({ objectMode: false, read() {} });
src.push(Buffer.from("hello"));
src.push(null);
const wrapped = new Readable().wrap(src);
let total = 0;
wrapped.on("data", (chunk) => {
  total += chunk.length;
});
wrapped.on("end", () => {
  console.log("wrap", total);
});
