// structuredClone with a transfer list: the source buffer is detached and
// the clone owns its bytes; a view over it follows the transferred buffer.
const ab = new ArrayBuffer(4);
const view = new Uint8Array(ab);
new Uint8Array(ab)[0] = 9;
const c: any = structuredClone(ab, { transfer: [ab] });
console.log("transfer", c.byteLength, new Uint8Array(c)[0], ab.byteLength, (ab as any).detached, view.length);
console.log("view after", String(view[0]));

const ab2 = new ArrayBuffer(4);
const sub = new Uint8Array(ab2, 1, 2);
const c2: any = structuredClone({ sub }, { transfer: [ab2] });
console.log("view clone", c2.sub.byteOffset, c2.sub.length, c2.sub.buffer.byteLength, ab2.detached);

const dup = new ArrayBuffer(2);
try { structuredClone(dup, { transfer: [dup, dup] }); } catch (e: any) { console.log("duplicate", e.constructor.name, JSON.stringify(e.message)); }
const dead = new ArrayBuffer(2);
(dead as any).transfer();
try { structuredClone(dead, { transfer: [dead] }); } catch (e: any) { console.log("detached", e.constructor.name, JSON.stringify(e.message)); }
const sab = new SharedArrayBuffer(2);
try { structuredClone(1, { transfer: [sab] }); } catch (e: any) { console.log("shared", e.constructor.name, JSON.stringify(e.message)); }
try { structuredClone(1, { transfer: [5 as any] }); } catch (e: any) { console.log("number", e.constructor.name, JSON.stringify(e.message)); }
const unused = new ArrayBuffer(2);
const c3: any = structuredClone({ a: 1 }, { transfer: [unused] });
console.log("unreachable", (unused as any).detached, JSON.stringify(c3));

// A refused list detaches nothing: a duplicate or an invalid member after a
// valid one leaves the valid buffer intact.
const firstKept = new ArrayBuffer(2);
try {
  structuredClone(firstKept, { transfer: [firstKept, firstKept] });
} catch (e: any) {
  console.log("duplicate keeps", e.constructor.name, JSON.stringify(e.message), firstKept.byteLength, (firstKept as any).detached);
}
const secondKept = new ArrayBuffer(2);
try {
  structuredClone(secondKept, { transfer: [secondKept, new DataView(new ArrayBuffer(1)) as any] });
} catch (e: any) {
  console.log("invalid keeps", e.constructor.name, JSON.stringify(e.message), secondKept.byteLength, (secondKept as any).detached);
}

// A DataView built without an explicit byteLength takes its length from the
// buffer it views, also when that buffer is transferred.
const dvBuf = new ArrayBuffer(8);
const dv = new DataView(dvBuf);
new Uint8Array(dvBuf)[0] = 7;
const c4: any = structuredClone({ dv }, { transfer: [dvBuf] });
console.log("dataview clone", c4.dv.byteOffset, c4.dv.byteLength, c4.dv.buffer.byteLength, new Uint8Array(c4.dv.buffer)[0]);
const dvOffBuf = new ArrayBuffer(8);
const dvOff = new DataView(dvOffBuf, 2);
const c5: any = structuredClone({ dvOff }, { transfer: [dvOffBuf] });
console.log("dataview offset clone", c5.dvOff.byteOffset, c5.dvOff.byteLength);

// Options the build cannot read (through a variable) still arm the registry.
const viaOptions = new ArrayBuffer(2);
const opts: any = { transfer: [viaOptions] };
const c6: any = structuredClone(viaOptions, opts);
console.log("variable options", c6.byteLength, (viaOptions as any).detached);
