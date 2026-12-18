// A Writable held as `any` whose _write is assigned after construction:
// Node reads this._write when doWrite runs, so the late function gets the
// write and the constructor's function does not.
import { Writable } from "node:stream";

const writable: any = new Writable({
  write(chunk: any, encoding: any, callback: any) {
    console.log("constructor write");
    callback();
  },
});
writable._write = function (chunk: any, encoding: any, callback: any) {
  console.log("late write");
  callback();
};
writable.on("finish", () => console.log("finish"));
writable.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
