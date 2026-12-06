// %s of a checked-dynamic value inspects it, and an error keeps its stack
// frames through that render. This program's only stack reader is that
// render, so it pins the whole-program gate that decides whether frames are
// captured at all.
import { format } from "node:util";

const packed: unknown[] = [new Error("dyn")];
const text = format("%s", packed[0]);
process.stdout.write(`s ${JSON.stringify(text.split("\n")[0])} ${text.includes("\n    at ")}\n`);
