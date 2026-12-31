// readline/promises Tab completion whose error cannot be reported: the
// completer throws (synchronously, then by rejecting) an object whose
// util.inspect.custom throws. kTabComplete's catch block fails while it
// composes "Tab completion error: ...", and its finally block still resumes
// the interface before that failure leaves as kTabComplete's rejection.
const readline = require("node:readline/promises");
const util = require("node:util");
const { PassThrough, Writable } = require("node:stream");

const writes = [];
const output = new Writable({
  write(chunk, _encoding, callback) {
    writes.push(chunk.toString());
    callback();
  },
});

function unreportable(label) {
  return {
    [util.inspect.custom]() {
      throw new Error(`cannot render ${label}`);
    },
  };
}

let mode = "sync";
const input = new PassThrough();
const rl = readline.createInterface({
  input,
  output,
  terminal: true,
  completer: (line) => {
    if (mode === "sync") throw unreportable("sync");
    return Promise.reject(unreportable("rejected"));
  },
});
rl.on("pause", () => console.log("pause"));
rl.on("resume", () => console.log("resume"));
process.on("unhandledRejection", (err) => {
  console.log("unhandled", err.message);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

async function main() {
  for (const next of ["sync", "rejected"]) {
    mode = next;
    writes.length = 0;
    input.write("x\t");
    console.log(next, "after tab");
    await tick();
    console.log(next, "settled", JSON.stringify(writes));
  }
  rl.close();
}
main();
