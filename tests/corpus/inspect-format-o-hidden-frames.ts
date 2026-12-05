// util.format's %o renders through the showHidden walk; an error keeps its
// stack frames there, as Node prints them. This program's only stack reader
// is that render, so it pins the whole-program gate that decides whether
// frames are captured at all.
import { format } from "node:util";

const text = format("%o", new Error("boom"));
process.stdout.write(`o ${JSON.stringify(text.split("\n")[0])} ${text.includes("\n    at ")}\n`);
