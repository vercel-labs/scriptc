// A BYOB read answers Node's own view of the transferred buffer: the result
// is a view over the destination's storage at the same byte offset, holding
// the whole elements filled (floor of the bytes over the element size), with
// the destination's type — a Buffer stays a Buffer, a DataView a DataView.
// A buffer Node cannot transfer (a pooled Buffer, a WebAssembly.Memory view)
// rejects the read with the same TypeError and stays attached.

function bytes(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(i + 1);
  return new Uint8Array(out);
}

function source() {
  let controller;
  const stream = new ReadableStream({
    type: "bytes",
    start(c) {
      controller = c;
    },
  });
  return { stream, controller };
}

function describe(value) {
  if (value === undefined) return "undefined";
  return `${value.constructor.name} ${value.byteLength}/${value.length}@${value.byteOffset}`;
}

// Every element type, a partial fill that is not a whole multiple, then a
// cancel: the value holds the whole elements only and nothing overruns.
const typed = [
  ["Int8Array", Int8Array],
  ["Uint8Array", Uint8Array],
  ["Uint8ClampedArray", Uint8ClampedArray],
  ["Int16Array", Int16Array],
  ["Uint16Array", Uint16Array],
  ["Int32Array", Int32Array],
  ["Uint32Array", Uint32Array],
  ["Float32Array", Float32Array],
  ["Float64Array", Float64Array],
  ["BigInt64Array", BigInt64Array],
  ["BigUint64Array", BigUint64Array],
];
for (const [name, Ctor] of typed) {
  const width = Ctor.BYTES_PER_ELEMENT;
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = new Ctor(4);
  const pending = reader.read(dest);
  controller.enqueue(bytes(width * 2 - width / 2));
  await new Promise((r) => setTimeout(r, 0));
  await reader.cancel();
  const { value, done } = await pending;
  console.log(name, "cancel", done, describe(value), "dest", dest.length, dest.byteLength, dest.buffer.detached);
}

// Cancel with nothing filled: done, undefined, and the buffer is taken too.
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = new Uint16Array(4);
  const pending = reader.read(dest);
  await new Promise((r) => setTimeout(r, 0));
  await reader.cancel();
  const { value, done } = await pending;
  console.log("cancel0", done, describe(value), dest.length, dest.buffer.detached);
}

// Cancel right after a full fill.
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = new Uint16Array(4);
  const pending = reader.read(dest);
  controller.enqueue(bytes(8));
  await new Promise((r) => setTimeout(r, 0));
  await reader.cancel();
  const { value, done } = await pending;
  console.log("full", done, describe(value));
}

// A view at an offset keeps that offset in the answer.
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const ab = new ArrayBuffer(16);
  const dest = new Uint16Array(ab, 4, 4);
  const pending = reader.read(dest);
  controller.enqueue(bytes(6));
  await new Promise((r) => setTimeout(r, 0));
  const { value } = await pending;
  console.log("offset", describe(value), ab.detached);
  await reader.cancel();
}

// A DataView stays a DataView at its offset.
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const ab = new ArrayBuffer(16);
  const dest = new DataView(ab, 4, 6);
  const pending = reader.read(dest);
  controller.enqueue(bytes(3));
  await new Promise((r) => setTimeout(r, 0));
  const { value } = await pending;
  console.log("dataview", value instanceof DataView, describe(value), ab.detached);
  await reader.cancel();
}

// Buffer in, Buffer out: a normal Buffer is transferable.
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = Buffer.alloc(8);
  const pending = reader.read(dest);
  controller.enqueue(bytes(3));
  await new Promise((r) => setTimeout(r, 0));
  const { value } = await pending;
  console.log("buffer", value instanceof Buffer, value.constructor.name, describe(value));
  await reader.cancel();
}
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const ab = new ArrayBuffer(16);
  const dest = Buffer.from(ab, 4, 6);
  const pending = reader.read(dest);
  controller.enqueue(bytes(3));
  await new Promise((r) => setTimeout(r, 0));
  const { value } = await pending;
  console.log("buffer-from", value instanceof Buffer, describe(value), ab.detached);
  await reader.cancel();
}
{
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = new Uint8Array(8);
  const pending = reader.read(dest);
  controller.enqueue(bytes(3));
  await new Promise((r) => setTimeout(r, 0));
  const { value } = await pending;
  console.log("uint8", value instanceof Buffer, describe(value));
  await reader.cancel();
}

// A buffer Node cannot transfer: the read rejects with its TypeError and the
// buffer stays attached. (A WebAssembly.Memory view takes the same branch;
// it is measured against Node in the packet's report, not here, because a
// wasm view alone leaves a bytes value in the RC audit at exit.)
for (const [name, make] of [
  ["pool", () => Buffer.allocUnsafe(8)],
  ["buffer-from-array", () => Buffer.from([1, 2, 3, 4])],
]) {
  const { stream, controller } = source();
  const reader = stream.getReader({ mode: "byob" });
  const dest = make();
  const answer = await reader.read(dest).catch((err) => ({ err }));
  if (answer.err) console.log(name, "rejected", answer.err.name, answer.err.message);
  else console.log(name, "answered", describe(answer.value));
  console.log(name, "attached", dest.length, dest.byteLength, dest.buffer.detached);
  await reader.cancel().catch(() => {});
}
