import { Transform } from "node:stream";
const outer = new Transform({
  flush(cb) {
    const inner = new Transform({
      flush: (cb2) => {
        console.log("closedOverOuter=" + (this === outer));
        cb2();
      },
    });
    inner.resume();
    inner.end();
    cb();
  },
});
const shadow = outer["_flush"];
console.log("shadowIsFunction=" + (typeof shadow === "function"));
outer.resume();
outer.end();
