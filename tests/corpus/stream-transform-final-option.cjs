// A Transform or PassThrough built by a constructor function takes
// options.final: Node's Writable constructor assigns it to the instance's own
// _final, so the transform's writable side calls it before 'finish'. It sits
// beside options.flush rather than replacing it — _final answers, the
// prefinish step then runs _flush, and 'finish' follows — and an error from
// _final ends the stream with that error instead of flushing. A later own
// assignment shadows the option, as it shadows the prototype method.
'use strict';
const { PassThrough, Transform } = require("node:stream");
const { inherits } = require("node:util");

// Transform.call(this, options) over a constructor function: the pre-class
// shape whose stream the runtime builds from the options object.
function Call(options) {
  Transform.call(this, options);
}
inherits(Call, Transform);
Call.prototype._transform = function (chunk, encoding, callback) {
  callback(null, chunk);
};

function Pass(options) {
  PassThrough.call(this, options);
}
inherits(Pass, PassThrough);

// Each case builds one stream; run() drives it to 'close' and prints the
// events it reported, so the differential lane compares the whole order
// rather than single moments.
const cases = [
  [
    "final only",
    () =>
      new Call({
        final(callback) {
          console.log("  final ran");
          callback();
        },
      }),
  ],
  [
    "final beside flush",
    () =>
      new Call({
        final(callback) {
          console.log("  final ran");
          callback();
        },
        flush(callback) {
          console.log("  flush ran");
          callback(null, "!");
        },
      }),
  ],
  [
    "flush without final",
    () =>
      new Call({
        flush(callback) {
          console.log("  flush ran");
          callback(null, "!");
        },
      }),
  ],
  [
    "passthrough final",
    () =>
      new Pass({
        final(callback) {
          console.log("  final ran");
          callback();
        },
      }),
  ],
  [
    "final answers an error",
    () =>
      new Call({
        final(callback) {
          console.log("  final ran");
          callback(new Error("final failed"));
        },
        flush(callback) {
          console.log("  flush ran");
          callback();
        },
      }),
  ],
  [
    "assignment shadows the option",
    () => {
      const stream = new Call({
        final(callback) {
          console.log("  option final ran");
          callback();
        },
      });
      console.log("  the option is the own _final:", typeof stream._final === "function");
      stream._final = function (callback) {
        console.log("  assigned final ran");
        callback();
      };
      return stream;
    },
  ],
  [
    "asynchronous final",
    () =>
      new Call({
        final(callback) {
          console.log("  final starts");
          setTimeout(() => {
            console.log("  final answers");
            callback();
          }, 1);
        },
        flush(callback) {
          console.log("  flush ran");
          callback();
        },
      }),
  ],
];

function run(label, stream, next) {
  const trace = [];
  stream.on("data", (chunk) => trace.push("data " + String(chunk)));
  stream.on("end", () => trace.push("end"));
  stream.on("finish", () => trace.push("finish"));
  stream.on("error", (error) => trace.push("error " + error.message));
  stream.on("close", () => {
    console.log(label + ": " + trace.join(" "));
    next();
  });
  stream.write("a");
  stream.end();
}

function next() {
  const one = cases.shift();
  if (one !== undefined) run(one[0], one[1](), next);
}

next();
