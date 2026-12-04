// readline interface inputs and outputs evaluate in source order: an options
// literal's output helper before a later input helper, and positional
// arguments input before output.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

const order: string[] = [];
function outputStream(): PassThrough {
  order.push("output");
  return new PassThrough();
}
function inputStream(): typeof process.stdin {
  order.push("input");
  return process.stdin;
}

const options = createInterface({ output: outputStream(), input: inputStream() });
console.log("options", order.join(","));
options.close();

order.length = 0;
const positional = createInterface(inputStream(), outputStream());
console.log("positional", order.join(","));
positional.close();
