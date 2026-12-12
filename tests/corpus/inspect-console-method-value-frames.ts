// A Console instance's output method reached through a stored function value
// renders an error with its frames, as the direct call does. This program's
// only stack reader is that render.
import { Console } from "node:console";
import { Writable } from "node:stream";

const chunks: string[] = [];
const stream = new Writable({
  write(chunk: Buffer, _enc, cb) {
    chunks.push(chunk.toString());
    cb();
  },
});
const sink = new Console({ stdout: stream, stderr: stream });
const write = sink.log;
write(new Error("boom"));
const text = chunks.join("");
process.stdout.write(`console ${JSON.stringify(text.split("\n")[0])} ${text.includes("\n    at ")}\n`);
