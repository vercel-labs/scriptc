// structuredClone of a SharedArrayBuffer shares its memory, as Node's
// serializer does, and a view of one keeps its buffer and shares it: in
// either order, and for a view cloned on its own.
const sab = new SharedArrayBuffer(4);
new Uint8Array(sab)[0] = 5;
const copy: any = structuredClone(sab);
console.log("shared", copy.byteLength, new Uint8Array(copy)[0], Object.prototype.toString.call(copy));
new Uint8Array(copy)[1] = 7;
console.log("aliases", new Uint8Array(sab)[1]);

const view = new Uint8Array(sab, 1, 2);
const mixed: any = structuredClone({ sab, view });
console.log("mixed", Object.prototype.toString.call(mixed.sab), Object.prototype.toString.call(mixed.view),
  mixed.view.buffer === mixed.sab, mixed.view.byteOffset, mixed.view.length);
new Uint8Array(mixed.sab)[3] = 9;
console.log("shares", new Uint8Array(sab)[3]);

const rev: any = structuredClone({ view, sab });
console.log("rev", rev.view.buffer === rev.sab, Object.prototype.toString.call(rev.view));

const justView: any = structuredClone(view);
console.log("view only", Object.prototype.toString.call(justView), justView.byteOffset, justView.length);
new Uint8Array(justView.buffer)[0] = 4;
console.log("view shares", new Uint8Array(sab)[0]);

// A growable buffer that has grown clones at its current length and stays
// growable, as Node keeps maxByteLength; a view built without a length
// tracks the clone's growth.
const growable = new SharedArrayBuffer(4, { maxByteLength: 16 });
const track = new Uint8Array(growable);
track[0] = 5;
growable.grow(8);
track[7] = 9;
const grown: any = structuredClone({ growable, track });
const cloneSab: SharedArrayBuffer = grown.growable;
const cloneTrack: Uint8Array = grown.track;
console.log("grown", cloneSab.byteLength, cloneSab.maxByteLength, cloneSab.growable,
  new Uint8Array(cloneSab)[0], new Uint8Array(cloneSab)[7], cloneTrack.length);
cloneSab.grow(12);
console.log("grown view", cloneTrack.length, new Uint8Array(cloneSab).length);
new Uint8Array(cloneSab, 8)[0] = 3;
console.log("grown shares", growable.byteLength, new Uint8Array(growable)[8]);

// Two distinct buffers over one block of memory clone to two objects: the
// copy is keyed by the buffer, not by the memory it shares.
const base = new SharedArrayBuffer(4);
const twin = structuredClone(base);
const pair: any = structuredClone({ first: base, second: twin });
console.log("distinct clones", pair.first === pair.second, pair.first.byteLength,
  Object.prototype.toString.call(pair.second));
new Uint8Array(base)[0] = 3;
console.log("shared memory", new Uint8Array(pair.first)[0], new Uint8Array(pair.second)[0]);
const same: any = structuredClone({ a: base, b: base });
console.log("same object", same.a === same.b);
const linked: any = structuredClone({ base, view: new Uint8Array(base) });
console.log("view identity", linked.view.buffer === linked.base);

// A growable buffer whose length is not a multiple of the element size still
// takes a length-tracking view, and the clone of that view is built again.
const odd = new SharedArrayBuffer(4, { maxByteLength: 16 });
odd.grow(9);
const words = new Uint32Array(odd);
console.log("odd view", words.length, words.byteLength);
const oddCopy: any = structuredClone({ sab: odd, words });
const oddSab: SharedArrayBuffer = oddCopy.sab;
const oddWords: Uint32Array = oddCopy.words;
console.log("odd clone", oddSab.byteLength, oddSab.maxByteLength, oddWords.length);
oddSab.grow(12);
console.log("odd grown", oddWords.length, new Uint32Array(oddSab).length, odd.byteLength);
