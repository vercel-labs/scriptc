// A non-function assigned to _transform after construction: Node's write
// calls the value and the resulting TypeError escapes to the caller of
// end(); the stream does not report it through 'error'.
import { Transform } from "node:stream";

const transform: any = new Transform({
  transform(chunk: any, encoding: any, callback: any) {
    callback(null, chunk);
  },
});
transform._transform = 42;
transform.on("error", (error: Error) => console.log("error", error.message));
try {
  transform.end("x");
  console.log("end returned");
} catch (error: any) {
  console.log("caught", error.name, error.message);
}
setTimeout(() => console.log("late"), 100);
