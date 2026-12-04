// @requires-libnode
// A signal listener registered in the island throws a primitive string on
// every emit; a native try/catch catches each throw, so the run keeps going
// and the message becomes the runtime's pending exception every time. The
// harness's memory check runs it with "<count> rss" and reads the growth.
import { callSync } from "@scriptc/node";

callSync("./island.cjs", "register");
const count = Number(process.argv[2] ?? "2000");
const report = process.argv[3] === "rss";
const before = process.memoryUsage().rss;
let caught = 0;
for (let i = 0; i < count; i++) {
  try {
    process.emit("SIGUSR1");
  } catch {
    caught++;
  }
}
if (report) {
  const after = process.memoryUsage().rss;
  console.log("caught", caught, "rssDeltaMB", Math.round((after - before) / 1048576));
} else {
  console.log("caught", caught);
}
