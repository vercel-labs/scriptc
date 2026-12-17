// A constructor-function Transform's _final runs at end(): what it pushes
// reaches the readable side before 'end', and 'finish' follows.
import { Transform } from "node:stream";

function Upper(opts) {
  Transform.call(this, opts);
}
Object.setPrototypeOf(Upper.prototype, Transform.prototype);
Upper.prototype._transform = function (chunk, _encoding, callback) {
  callback(null, String(chunk).toUpperCase());
};
Upper.prototype._final = function (callback) {
  this.push("!done");
  callback();
};

const upper = new Upper();
const out = [];
upper.on("data", (chunk) => out.push(String(chunk)));
upper.on("end", () => console.log("data", out.join("|")));
upper.on("finish", () => console.log("finish"));
upper.end("ab");
