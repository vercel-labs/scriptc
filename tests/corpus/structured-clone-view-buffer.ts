// A typed array that owns its storage and its .buffer are two objects: the
// clone answers a typed array and an ArrayBuffer that share one fresh
// backing store, in either order. A DataView keeps its kind too.
const ta = new Uint8Array([1, 2]);
const viewFirst: any = structuredClone({ view: ta, buffer: ta.buffer });
console.log("view first", Object.prototype.toString.call(viewFirst.view),
  Object.prototype.toString.call(viewFirst.buffer), viewFirst.view.buffer === viewFirst.buffer,
  viewFirst.view.length, viewFirst.buffer.byteLength);
const bufferFirst: any = structuredClone({ buffer: ta.buffer, view: ta });
console.log("buffer first", Object.prototype.toString.call(bufferFirst.view),
  Object.prototype.toString.call(bufferFirst.buffer),
  bufferFirst.view.buffer === bufferFirst.buffer, bufferFirst.view.length,
  bufferFirst.buffer.byteLength);
const dv = new DataView(new ArrayBuffer(4));
const dataViewFirst: any = structuredClone({ view: dv, buffer: dv.buffer });
console.log("dataview first", Object.prototype.toString.call(dataViewFirst.view),
  Object.prototype.toString.call(dataViewFirst.buffer),
  dataViewFirst.view.buffer === dataViewFirst.buffer, dataViewFirst.view.byteLength);
const dataBufferFirst: any = structuredClone({ buffer: dv.buffer, view: dv });
console.log("dataview buffer first", Object.prototype.toString.call(dataBufferFirst.view),
  Object.prototype.toString.call(dataBufferFirst.buffer),
  dataBufferFirst.view.buffer === dataBufferFirst.buffer, dataBufferFirst.buffer.byteLength);
