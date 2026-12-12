// The same late _write assignment on a Duplex held as `any`: the writable
// side dispatches through the instance's function, not the option's.
import { Duplex } from "node:stream";

const duplex: any = new Duplex({
  read() {
    this.push(null);
  },
  write(chunk: any, encoding: any, callback: any) {
    console.log("constructor write");
    callback();
  },
});
duplex._write = function (chunk: any, encoding: any, callback: any) {
  console.log("late duplex write");
  callback();
};
duplex.resume();
duplex.end("x");
console.log("end returned");
setTimeout(() => console.log("late"), 100);
