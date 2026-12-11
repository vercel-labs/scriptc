// A Readable whose _read throws: Node's read turns the throw into the
// stream's error. Ten thousand of them exercise the error handoff's
// ownership; the sanitized lane must stay leak-free.
import { Readable } from "node:stream";

let errors = 0;
const held: any[] = [];
for (let i = 0; i < 10000; i++) {
  const stream = new Readable({
    read() {
      throw new Error("boom");
    },
  });
  stream.on("error", () => {
    errors++;
  });
  stream.read();
  held.push(stream);
}
setTimeout(() => console.log("errors", errors), 100);
