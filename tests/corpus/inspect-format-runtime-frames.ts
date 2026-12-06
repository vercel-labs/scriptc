// A format string the program picks at run time formats through the runtime
// formatter, which inspects an error with its stack frames. This program's
// only stack reader is that render, so it pins the whole-program gate that
// decides whether frames are captured at all.
import { format } from "node:util";

const choose = (shown: boolean): string => (shown ? "%o" : "%s");
const packed: unknown[] = [new Error("boom")];
const fn = (x: number): number => x;
const text = format(choose(true), packed[0], fn);
process.stdout.write(`r ${JSON.stringify(text.split("\n")[0])} ${text.includes("\n    at ")}\n`);
