// Writable.fromWeb sizes its buffer at the default highWaterMark of the mode
// it adapts: 16 objects is only the initial object default, and
// stream.setDefaultHighWaterMark(true, n) moves what an object-mode adapter
// built afterwards takes, because Node constructs the Writable whose state
// asks for the default instead of pinning a number. An explicit highWaterMark
// still wins, and the byte mode follows its own default.
import { Writable, getDefaultHighWaterMark, setDefaultHighWaterMark } from "node:stream";

function sink(): WritableStream<unknown> {
  return new WritableStream<unknown>({
    write() {},
  });
}

function show(label: string, writable: Writable): void {
  console.log(label, "objectMode", writable.writableObjectMode, "hwm", writable.writableHighWaterMark);
}

show("initial object", Writable.fromWeb(sink(), { objectMode: true }));
show("initial bytes", Writable.fromWeb(sink()));
console.log(
  "object default",
  getDefaultHighWaterMark(true),
  "bytes default",
  getDefaultHighWaterMark(false),
);

setDefaultHighWaterMark(true, 32);
console.log("moved object default", getDefaultHighWaterMark(true));
show("moved object", Writable.fromWeb(sink(), { objectMode: true }));
show("explicit object", Writable.fromWeb(sink(), { objectMode: true, highWaterMark: 8 }));

setDefaultHighWaterMark(false, 4096);
console.log("moved bytes default", getDefaultHighWaterMark(false));
show("moved bytes", Writable.fromWeb(sink()));
