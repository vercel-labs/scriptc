// Every createInterface option initializer evaluates where it appears in the
// options object, before the interface is built: an output helper that throws
// stops a later stdin-valued input helper, numeric and prompt values run in
// source order, and positional arguments evaluate left to right.
import { createInterface } from "node:readline";
import { createInterface as createPromises } from "node:readline/promises";
import { PassThrough } from "node:stream";

const order: string[] = [];
function throwingOut(): PassThrough {
  order.push("output");
  throw new Error("output denied");
}
function effectfulStdin(): typeof process.stdin {
  order.push("input");
  return process.stdin;
}

try {
  createInterface({ output: throwingOut(), input: effectfulStdin() }).close();
  console.log("throwing", "returned");
} catch (error) {
  console.log("throwing", (error as Error).message, order.join(","));
}

function tab(): number {
  order.push("tab");
  return 4;
}
function promptText(): string {
  order.push("prompt");
  return "> ";
}
function outStream(): PassThrough {
  order.push("output");
  return new PassThrough();
}
function inputStream(): typeof process.stdin {
  order.push("input");
  return process.stdin;
}

order.length = 0;
const options = createInterface({
  tabSize: tab(),
  output: outStream(),
  prompt: promptText(),
  input: inputStream(),
});
console.log("options", order.join(","));
options.close();

order.length = 0;
const promiseUi = createPromises({ output: outStream(), input: inputStream() });
console.log("promises", order.join(","));
promiseUi.close();

order.length = 0;
const positional = createInterface(inputStream(), outStream());
console.log("positional", order.join(","));
positional.close();
