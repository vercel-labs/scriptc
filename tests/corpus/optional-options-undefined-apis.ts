// setTimeout's delay, zlib's level and crypto's outputLength accept an
// explicit undefined through an optional parameter, each taking its Node
// default instead of narrowing the undefined arm.
import * as zlib from "node:zlib";
import * as crypto from "node:crypto";

function wait(delay?: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delay));
}

function gzip(level?: number): number {
  return zlib.gzipSync("hello", { level }).length;
}

function shakeLength(outputLength?: number): number {
  return crypto.createHash("shake256", { outputLength }).update("hello").digest("hex").length;
}

await wait();
await wait(undefined);
await wait(1);
console.log("timer ok");
console.log("zlib", gzip(), gzip(undefined), gzip(9));
console.log("crypto", shakeLength(), shakeLength(undefined), shakeLength(16), shakeLength(32));
