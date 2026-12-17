// finished() reports a stream's error even when a for-await loop is the
// only thing that consumes it: the iterator's rejection is not the only
// watcher the error belongs to.
import { Readable, finished } from "node:stream";

// A for-await loop consuming the error must not starve the watcher.
const alone = [];
const a = new Readable({
  autoDestroy: false,
  emitClose: false,
  read() {
    this.destroy(new Error("boom"));
  },
});
finished(a, (error) => alone.push(`finished ${error ? error.message : "done"}`));
try {
  for await (const _chunk of a) {
  }
} catch (e) {
  alone.push(`caught ${e.message}`);
}
console.log(`alone: ${alone.join(", ")}`);

// A user 'error' listener changes nothing about that report.
const beside = [];
const b = new Readable({
  autoDestroy: false,
  emitClose: false,
  read() {
    this.destroy(new Error("boom"));
  },
});
b.on("error", (e) => beside.push(`error ${e.message}`));
finished(b, (error) => beside.push(`finished ${error ? error.message : "done"}`));
try {
  for await (const _chunk of b) {
  }
} catch (e) {
  beside.push(`caught ${e.message}`);
}
console.log(`beside: ${beside.join(", ")}`);

// The promise form settles with the same error.
const c = new Readable({
  autoDestroy: false,
  emitClose: false,
  read() {
    this.destroy(new Error("boom"));
  },
});
const pending = new Promise((resolve) => {
  finished(c, (error) => resolve(error ? `error ${error.message}` : "done"));
});
try {
  for await (const _chunk of c) {
  }
} catch {}
console.log(`promise: ${await pending}`);
