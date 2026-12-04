// Arguments and receivers of stdin/readline operations evaluate in Node's
// source order and stay in the static tier under --strict.
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

const input = process.stdin;

function encoding(): "utf8" {
  return "utf8";
}
function getInput(): typeof process.stdin {
  return process.stdin;
}
const holder = {
  get input(): typeof process.stdin {
    return process.stdin;
  },
};
function outputStream(): PassThrough {
  return new PassThrough();
}

export function encAlias(): void {
  input.setEncoding(encoding());
}
export function encDirect(): void {
  process.stdin.setEncoding(encoding());
}
export function readable(): number {
  return getInput().readableLength;
}
export function raw(): boolean | undefined {
  return holder.input.isRaw;
}
export function iface(): void {
  createInterface({ output: outputStream(), input: getInput() }).close();
}

encAlias();
encDirect();
readable();
raw();
iface();
