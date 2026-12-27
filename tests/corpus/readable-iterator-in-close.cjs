// An async iterator read started synchronously from a 'close' listener on
// an already-ended readable answers the end sentinel: the destroy hook's
// completion no longer parks the iterator once 'close' is being delivered.
const { Readable } = require("node:stream");

const stream = new Readable({
  read() {},
  destroy(error, callback) {
    callback(error);
  },
});
const iterator = stream[Symbol.asyncIterator]();
stream.on("close", () => {
  console.log("close");
  iterator.next().then(
    (value) => {
      console.log("next", value.done, value.value);
      process.exit(0);
    },
    (error) => {
      console.log("next error", error.message);
      process.exit(1);
    },
  );
});
stream.resume();
setTimeout(() => stream.push(null), 10);
setTimeout(() => {
  console.log("pending");
  process.exit(2);
}, 2000);
