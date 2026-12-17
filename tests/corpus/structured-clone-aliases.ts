// structuredClone keeps aliases: a value the source holds twice answers one
// copy, as Node's serializer does, so a write through one holder is visible
// through the other and the source is untouched.
const shared: any = { v: 1 };
const clone: any = structuredClone({ a: shared, b: shared, c: { d: shared } });
console.log("object", clone.a === clone.b, clone.a === clone.c.d, clone.a !== shared);
clone.a.v = 2;
console.log("mutation", clone.b.v, clone.c.d.v, shared.v);

const arr: any = [1];
const arrClone: any = structuredClone({ a: arr, b: arr });
console.log("array", arrClone.a === arrClone.b);
arrClone.a.push(2);
console.log("array mutation", arrClone.b.length, arr.length);

const list: any = [shared, shared];
const listClone: any = structuredClone(list);
console.log("list", listClone[0] === listClone[1], listClone[0] !== shared);

const map = new Map([["k", 1]]);
const set = new Set([1]);
const collections: any = structuredClone({ m1: map, m2: map, s1: set, s2: set });
console.log("collections", collections.m1 === collections.m2, collections.s1 === collections.s2);

const date = new Date(5);
const dates: any = structuredClone({ d1: date, d2: date });
const copiedDate = dates.d1 as Date;
console.log("date", dates.d1 === dates.d2, copiedDate.getTime());

const bytes = new Uint8Array([1, 2]);
const byteClone: any = structuredClone({ b1: bytes, b2: bytes });
const firstBytes = byteClone.b1 as Uint8Array;
const secondBytes = byteClone.b2 as Uint8Array;
console.log("bytes", firstBytes === secondBytes, firstBytes.length, firstBytes[0]);

// Two views of one ArrayBuffer clone to two views of one fresh ArrayBuffer.
const buffer = new ArrayBuffer(8);
const view1 = new Uint8Array(buffer);
const view2 = new Uint8Array(buffer);
console.log("source buffers", view1.buffer === view2.buffer);
const views: any = structuredClone({ view1, view2 });
const copiedView1 = views.view1 as Uint8Array;
const copiedView2 = views.view2 as Uint8Array;
console.log("views", copiedView1.buffer === copiedView2.buffer, copiedView1.byteLength, copiedView2.byteLength);

const blob = new Blob(["z"]);
const blobs: any = structuredClone({ x: blob, y: blob });
const firstBlob = blobs.x as Blob;
const secondBlob = blobs.y as Blob;
console.log("blob", firstBlob === secondBlob, firstBlob.size, secondBlob.size);

// An error already clones once per call; it is one copy too.
const error: any = new RangeError("e");
const errors: any = structuredClone({ first: error, second: error });
console.log("error", errors.first === errors.second);

// A structure with no shared value keeps separate copies.
const single: any = { only: { k: 1 } };
const singleClone: any = structuredClone(single);
console.log("distinct", singleClone.only !== single.only);

// A buffer clones as a fresh buffer; a DataView keeps its kind and shares
// the copy every view of the same source buffer holds.
const binary = new ArrayBuffer(4);
new Uint8Array(binary)[0] = 9;
const binaryClone: any = structuredClone(binary);
console.log("arraybuffer", binaryClone.byteLength, Object.prototype.toString.call(binaryClone),
  new Uint8Array(binaryClone)[0], new Uint8Array(binary)[0]);
new Uint8Array(binaryClone)[0] = 3;
console.log("copy not shared", new Uint8Array(binaryClone)[0], new Uint8Array(binary)[0]);

const data = new DataView(binary);
data.setInt8(1, 7);
const copies: any = structuredClone({ binary, view: new Uint8Array(binary, 0, 2), data });
console.log("shared buffer", copies.view.buffer === copies.binary, copies.data.buffer === copies.binary,
  copies.data.byteLength, Object.prototype.toString.call(copies.data), copies.data instanceof DataView);
