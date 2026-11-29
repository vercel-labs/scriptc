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
