// Readable, Writable, Duplex, Transform and PassThrough option records built dynamically or with spreads apply options.signal: a live signal destroys the stream with AbortError, an already-aborted signal destroys it during construction (before a construct option is scheduled), falsy signals are ignored, and an invalid signal throws ERR_INVALID_ARG_TYPE whether the options arrive directly, boxed in a typed record, or through a stream class held as a value; duplexPair applies it to both sides.
import { Readable, Writable, Duplex, Transform, PassThrough, duplexPair } from "node:stream";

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
const preConstruct = (label, make, opts) =>
  new Promise((resolve) => {
    const ac = new AbortController();
    ac.abort("stop");
    const events = [];
    const stream = make({
      ...opts,
      signal: ac.signal,
      construct(cb) {
        events.push("construct");
        cb(new Error("ctor"));
      },
    });
    stream.on("error", (e) => events.push(`error:${e.name}`));
    stream.on("close", () => events.push("close"));
    setTimeout(() => {
      console.log(label, events.join(","));
      resolve();
    }, 20);
  });
const dropHook = (label, make, opts) =>
  new Promise((resolve) => {
    const ac = new AbortController();
    ac.abort("stop");
    const events = [];
    const options = {
      ...opts,
      signal: ac.signal,
      construct(cb) {
        events.push("construct");
        cb();
      },
      destroy(err, cb) {
        events.push(`destroy:${err.name}`);
        delete options.construct;
        cb(err);
      },
    };
    const stream = make(options);
    stream.on("error", (e) => events.push(`error:${e.name}`));
    stream.on("close", () => events.push("close"));
    setTimeout(() => {
      console.log(label, events.join(","));
      resolve();
    }, 20);
  });
function buildValueReadable(opts) {
  const C = Readable;
  return new C(opts);
}
function buildValueWritable(opts) {
  const C = Writable;
  return new C(opts);
}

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
for (const [label, opts] of [
  ["value readable", { ...readOpts, signal: {} }],
  ["value writable", { ...writeOpts, signal: 7 }],
]) {
  try {
    if (label === "value readable") buildValueReadable(opts);
    else buildValueWritable(opts);
    console.log("bad", label, "no throw");
  } catch (e) {
    console.log("bad", label, "threw", e.name, e.code);
  }
}
for (const [label, opts] of [
  ["boxed readable", { ...readOpts, signal: {} }],
  ["boxed writable", { ...writeOpts, signal: 7 }],
]) {
  try {
    makeReadable(opts);
    console.log("bad", label, "no throw");
  } catch (e) {
    console.log("bad", label, "threw", e.name, e.code);
  }
}
try {
  duplexPair({ signal: {} });
  console.log("bad pair no throw");
} catch (e) {
  console.log("bad pair threw", e.name, e.code);
}
await preConstruct("pre construct readable", makeReadable, readOpts);
await preConstruct("pre construct duplex", makeDuplex, duplexOpts);
await preConstruct("pre construct sub", makeSub, readOpts);
await dropHook("hook dropped readable", makeReadable, readOpts);
await dropHook("hook dropped duplex", makeDuplex, duplexOpts);
await dropHook("hook dropped sub", makeSub, readOpts);
const pairAbort = new AbortController();
const pair = duplexPair({ signal: pairAbort.signal });
const pairEvents = [];
pair[0].on("error", (e) => pairEvents.push(`first:${e.name}`));
pair[1].on("error", (e) => pairEvents.push(`second:${e.name}`));
pair[0].on("close", () => pairEvents.push("first:close"));
pair[1].on("close", () => pairEvents.push("second:close"));
pairAbort.abort();
await new Promise((resolve) => setTimeout(resolve, 20));
console.log("pair abort", pairEvents.join(","));
console.log("done");
