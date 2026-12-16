// rl.cursor reads as undefined on an interface that is not a terminal, and
// listener registration returns the interface so chains keep registering.
import * as readline from "node:readline";
import * as readlinePromises from "node:readline/promises";
import { PassThrough, Readable, Writable } from "node:stream";

function quiet(): Writable {
  return new Writable({
    write(_chunk: Buffer, _encoding, callback) {
      callback();
    },
  });
}

const plain = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
});
console.log("cursor", plain.cursor, typeof plain.cursor, plain.cursor === undefined);
console.log("cursor fallback", plain.cursor ?? -1, `${plain.cursor}`);
const held: readline.Interface = plain;
console.log("held cursor", held.cursor);
plain.write("ignored");
console.log("after write", plain.cursor, JSON.stringify(plain.line));
plain.close();
console.log("after close", plain.cursor, plain.line, plain.terminal);

const promised = readlinePromises.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
});
console.log("promises cursor", promised.cursor, typeof promised.cursor);
promised.close();

const terminal = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: true,
});
terminal.write("abc");
console.log("terminal cursor", terminal.cursor, typeof terminal.cursor, terminal.cursor + 1);
terminal.close();

const chained = readline.createInterface({ input: Readable.from(["a\nb\n"]) });
const registered = chained
  .on("line", (line: string) => console.log("line", line))
  .once("line", (line: string) => console.log("first", line))
  .addListener("close", () => console.log("closed"));
console.log("chain returns the interface", registered === chained);
console.log("line listeners", chained.listenerCount("line"));

const direct = readline
  .createInterface({ input: Readable.from(["c\nd\n"]) })
  .on("line", (line: string) => console.log("direct", line))
  .on("close", () => console.log("direct close"));
console.log("direct chain", direct.terminal);

const noop = (): void => {};
const removed = chained.removeListener("pause", noop).off("pause", noop);
console.log("removal chains", removed === chained);
const prepended = chained.prependListener("pause", noop).prependOnceListener("resume", noop);
console.log("prepend chains", prepended === chained, chained.listenerCount("pause"));

const cleared = readline.createInterface({ input: new PassThrough() });
cleared.on("line", noop);
console.log(
  "removeAllListeners chains",
  cleared.removeAllListeners("line") === cleared,
  cleared.listenerCount("line"),
);
cleared.close();

const prompt = readline.createInterface({ input: new PassThrough(), output: quiet() });
console.log("default prompt", JSON.stringify(prompt.getPrompt()));
prompt.setPrompt(JSON.parse("42"));
const read = prompt.getPrompt();
console.log("stored prompt", typeof read, read);
const asserted = prompt.getPrompt()!;
console.log("asserted prompt", typeof asserted, asserted);
function promptInScope(iface: readline.Interface): void {
  iface.setPrompt(JSON.parse('{"kind":"object"}'));
  const held = iface.getPrompt()!;
  console.log("scoped prompt", typeof held, JSON.stringify(held));
}
promptInScope(prompt);
prompt.setPrompt("send me ");
console.log("string prompt", prompt.getPrompt() === "send me ", prompt.getPrompt() + "!");
prompt.close();

const optionPrompt = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
  prompt: JSON.parse("42"),
});
console.log("option prompt", typeof optionPrompt.getPrompt(), optionPrompt.getPrompt());
optionPrompt.close();
const nullPrompt = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
  prompt: JSON.parse("null"),
});
console.log("null option prompt", typeof nullPrompt.getPrompt(), nullPrompt.getPrompt());
nullPrompt.close();
function absent(): string | undefined {
  return undefined;
}
const absentPrompt = readline.createInterface({
  input: new PassThrough(),
  output: quiet(),
  terminal: false,
  prompt: absent(),
});
console.log("undefined option prompt", JSON.stringify(absentPrompt.getPrompt()));
absentPrompt.close();

const promiseChain = readlinePromises
  .createInterface({ input: Readable.from(["e\n"]), terminal: false })
  .on("line", (line: string) => console.log("promises line", line))
  .once("close", () => console.log("promises close"));
console.log("promises chain", promiseChain.terminal);
function stdinPrompt(json: string): void {
  const held = JSON.parse(json);
  const iface = readline.createInterface({ input: process.stdin, prompt: held });
  console.log("stdin prompt", json, typeof iface.getPrompt(), JSON.stringify(iface.getPrompt()));
  iface.close();
}
stdinPrompt('42');
stdinPrompt('null');
stdinPrompt('"text"');

function stdinAbsent(): void {
  const held: string | undefined = undefined;
  const iface = readline.createInterface({ input: process.stdin, prompt: held });
  console.log("stdin absent prompt", JSON.stringify(iface.getPrompt()));
  iface.close();
}
stdinAbsent();
