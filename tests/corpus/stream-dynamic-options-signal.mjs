// Readable, Writable, Duplex, Transform and PassThrough option records built dynamically or with spreads apply options.signal: a live signal destroys the stream with AbortError, an already-aborted signal destroys it during construction, falsy signals are ignored, and an invalid signal throws ERR_INVALID_ARG_TYPE.
import { Readable, Writable, Duplex, Transform, PassThrough } from "node:stream";

function makeReadable(opts) {
  return new Readable(opts);
}
function makeWritable(opts) {
  return new Writable(opts);
}
function makeDuplex(opts) {
  return new Duplex(opts);
}
function makeTransform(opts) {
  return new Transform(opts);
}
function makePassthrough(opts) {
  return new PassThrough(opts);
}
function makeSpreadReadable(opts) {
  let merged = { ...opts, read() {} };
  return new Readable(merged);
}
function makeSpreadWritable(opts) {
  let merged = { ...opts, write(_c, _e, cb) { cb(); } };
  return new Writable(merged);
}
function makeSpreadDuplex(opts) {
  let merged = { ...opts, read() {}, write(_c, _e, cb) { cb(); } };
  return new Duplex(merged);
}
function makeSpreadTransform(opts) {
  let merged = { ...opts, transform(_c, _e, cb) { cb(); } };
  return new Transform(merged);
}
class SubReadable extends Readable {
  constructor(opts) {
    super(opts);
  }
  _read() {}
}
const makeSub = (opts) => new SubReadable(opts);
const readOpts = { read() {} };
const writeOpts = { write(_c, _e, cb) { cb(); } };
const duplexOpts = { read() {}, write(_c, _e, cb) { cb(); } };
const transformOpts = { transform(_c, _e, cb) { cb(); } };

const live = (label, make, opts) =>
  new Promise((resolve) => {
    const ac = new AbortController();
    const stream = make({ ...opts, signal: ac.signal });
    const events = [];
    stream.on("error", (e) => events.push(`error:${e.name}`));
    stream.on("close", () => {
      console.log(label, events.join(","));
      resolve();
    });
    ac.abort();
  });
const pre = (label, make, opts) =>
  new Promise((resolve) => {
    const ac = new AbortController();
    ac.abort("stop");
    let stream;
    try {
      stream = make({ ...opts, signal: ac.signal });
    } catch (e) {
      console.log(label, "threw", e.name, e.code);
      resolve();
      return;
    }
    console.log(label, "constructed");
    stream.on("error", (e) => console.log(label, "error", e.name, e.message));
    stream.on("close", () => { console.log(label, "close"); resolve(); });
  });

for (const [label, make, opts] of [
  ["readable", makeReadable, readOpts],
  ["writable", makeWritable, writeOpts],
  ["duplex", makeDuplex, duplexOpts],
  ["transform", makeTransform, transformOpts],
  ["passthrough", makePassthrough, {}],
  ["spread readable", makeSpreadReadable, {}],
  ["spread writable", makeSpreadWritable, {}],
  ["spread duplex", makeSpreadDuplex, {}],
  ["spread transform", makeSpreadTransform, {}],
  ["sub readable", makeSub, readOpts],
]) {
  await live(`live ${label}`, make, opts);
  await pre(`pre ${label}`, make, opts);
}
for (const sig of [null, undefined, false, 0, ""]) {
  const stream = makeReadable({ ...readOpts, signal: sig });
  console.log("falsy", JSON.stringify(sig), stream.destroyed, stream.errored);
  stream.destroy();
}
for (const sig of [{}, 7, "s"]) {
  try {
    makeReadable({ ...readOpts, signal: sig });
    console.log("bad no throw", JSON.stringify(sig));
  } catch (e) {
    console.log("bad threw", JSON.stringify(sig), e.name, e.code);
  }
  try {
    makeSub({ signal: sig });
    console.log("bad sub no throw", JSON.stringify(sig));
  } catch (e) {
    console.log("bad sub threw", JSON.stringify(sig), e.name, e.code);
  }
}
console.log("done");
