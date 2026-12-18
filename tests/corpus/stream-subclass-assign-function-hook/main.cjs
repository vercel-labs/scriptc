// Assigning a function to a stream subclass's _flush is Node's own instance
// property: it reads back, the machinery runs it, and a delete clears it so
// the hook stops running.
const { Transform } = require("node:stream");

function fileScopeFlush(cb) {
  console.log("file flush ran");
  cb();
}

class T extends Transform {
  constructor() {
    super({ transform(chunk, enc, cb) { cb(null, chunk); } });
  }
}

const t1 = new T();
t1._flush = fileScopeFlush;
console.log(
  "file identity",
  t1._flush === fileScopeFlush,
  typeof t1._flush,
  Object.prototype.hasOwnProperty.call(t1, "_flush"),
);
t1.resume();
t1.on("finish", () => {
  console.log("file finish");
  delete t1._flush;
  console.log(
    "file after",
    typeof t1._flush,
    t1._flush === undefined,
    Object.prototype.hasOwnProperty.call(t1, "_flush"),
  );
  const t2 = new T();
  t2._flush = function (cb) {
    console.log("inline flush ran");
    cb();
  };
  console.log("inline own", Object.prototype.hasOwnProperty.call(t2, "_flush"), typeof t2._flush);
  t2.resume();
  t2.on("finish", () => {
    console.log("inline finish");
    delete t2._flush;
    console.log(
      "inline after",
      typeof t2._flush,
      Object.prototype.hasOwnProperty.call(t2, "_flush"),
    );
    const fv = function (cb) {
      console.log("variable flush ran");
      cb();
    };
    const t3 = new T();
    t3._flush = fv;
    console.log("variable identity", t3._flush === fv);
    t3.resume();
    t3.on("finish", () => {
      console.log("variable finish");
      delete t3._flush;
      console.log(
        "variable after",
        t3._flush === undefined,
        Object.prototype.hasOwnProperty.call(t3, "_flush"),
      );
      // The deleted hook no longer runs when the stream finishes.
      const t4 = new T();
      t4._flush = fileScopeFlush;
      delete t4._flush;
      t4.resume();
      t4.on("finish", () => {
        console.log("deleted finish");
        setTimeout(() => console.log("done"), 100);
      });
      t4.end("d");
    });
    t3.end("c");
  });
  t2.end("b");
});
t1.end("a");
