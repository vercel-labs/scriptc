const { Transform } = require("node:stream");
const t = new Transform({ transform(chunk, enc, cb) { cb(null, chunk); } });
t._transform = function () {
  throw new Error("transform boom");
};
t.on("error", (error) => console.log("error-event", error.message));
try {
  t.write("x");
  console.log("write-returned");
} catch (error) {
  console.log("caught", error.message);
}
setTimeout(() => console.log("end"), 60);
