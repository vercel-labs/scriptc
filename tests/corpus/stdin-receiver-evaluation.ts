// Evaluating a stdin-typed receiver is part of the call: an authorizing
// helper that throws, or a getter that throws, must run before the native
// stdin operation. readline's process.stdin shortcut evaluates its input
// expression the same way, even though the interface reads fd 0.
import { createInterface } from "node:readline";

function denied(what: string): typeof process.stdin {
  throw new Error(what);
}

const holder = {
  get stream(): typeof process.stdin {
    throw new Error("getter denied");
  },
};

try {
  denied("pause denied").pause();
  console.log("pause", "returned");
} catch (error) {
  console.log("pause", (error as Error).message);
}
try {
  denied("encoding denied").setEncoding("utf8");
  console.log("encoding", "returned");
} catch (error) {
  console.log("encoding", (error as Error).message);
}
try {
  denied("read denied").read();
  console.log("read", "returned");
} catch (error) {
  console.log("read", (error as Error).message);
}
try {
  createInterface({ input: denied("readline denied") });
  console.log("readline", "returned");
} catch (error) {
  console.log("readline", (error as Error).message);
}
try {
  holder.stream.pause();
  console.log("getter", "returned");
} catch (error) {
  console.log("getter", (error as Error).message);
}
console.log("done");
