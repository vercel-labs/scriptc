// util.inspect reached through a stored function value renders an error the
// way the direct call does: the heading and its captured frames. This
// program's only stack reader is that render.
import { inspect } from "node:util";

const render = inspect;
const text = render(new Error("boom"));
process.stdout.write(`inspect ${JSON.stringify(text.split("\n")[0])} ${text.includes("\n    at ")}\n`);
