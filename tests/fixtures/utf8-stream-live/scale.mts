// Streams whose open fails keep their error until the deferred completion
// runs; releasing the program's references and letting those completions
// free the streams is the cleanup the linearity test times. Usage:
//   scale <count> <directory>   (the directory exists; its subdirectories
//                                do not, so every open fails)
import * as fs from "node:fs";

const count = Number(process.argv[2]);
const dir = String(process.argv[3]);
const held: any[] = [];
for (let i = 0; i < count; i++) {
  const stream = new fs.Utf8Stream({ dest: `${dir}/missing-${i}/log.txt` });
  stream.on("error", () => {});
  held.push(stream);
}
const started = performance.now();
for (let i = 0; i < count; i++) held[i] = null;
setTimeout(() => {
  console.log(JSON.stringify({ count, ms: Math.round(performance.now() - started) }));
}, 50);
