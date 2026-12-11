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
function resizeEvent(): "resize" {
  return "resize";
}
function stdinEvent(): "end" {
  return "end";
}
function tabSize(): number {
  return 4;
}
function promptText(): string {
  return "> ";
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
export function resize(): void {
  process.stdout.on(resizeEvent(), () => {});
  process.stdout.once(resizeEvent(), () => {});
}
export function stdinRegistration(): void {
  input.on(stdinEvent(), () => {});
}
export function ifaceOptions(): void {
  createInterface({
    tabSize: tabSize(),
    output: outputStream(),
    prompt: promptText(),
    input: getInput(),
  }).close();
}

encAlias();
encDirect();
readable();
raw();
iface();
resize();
stdinRegistration();
ifaceOptions();
