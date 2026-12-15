// util.inspect of a WritableStreamDefaultWriter reads `closed`/`ready`, whose
// promises are created during the walk. Promise creation runs async_hooks init
// callbacks synchronously; a callback that releases the writer lock detaches
// the stream. The inspector must re-check the writer's binding before it
// dereferences the stream again, and raise Node's invalid-state TypeError.
import { WritableStream } from "node:stream/web";
import { createHook } from "node:async_hooks";
import { inspect } from "node:util";

const stream = new WritableStream({ write() {} });
const writer = stream.getWriter();
let armed = false;
const hook = createHook({
  init(_id: number, type: string) {
    if (armed && type === "PROMISE") {
      armed = false;
      writer.releaseLock();
    }
  },
});
hook.enable();
armed = true;
try {
  console.log("inspected", inspect(writer));
} catch (e) {
  console.log("inspect threw", (e as Error).name, (e as Error).message);
}
hook.disable();
