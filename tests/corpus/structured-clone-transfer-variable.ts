// A transfer list the build cannot read (a variable, a call answer, a list
// inside a literal options object) still arms the buffer registry and is
// validated like Node: a valid list transfers, a non-object member is the
// TypeError naming its index, and a non-ArrayBuffer object is the
// DataCloneError, with every buffer left usable when the list is refused.
const ab = new ArrayBuffer(4);
new Uint8Array(ab)[0] = 7;
const list = [ab];
const c: any = structuredClone({ v: 1 }, { transfer: list });
console.log("variable list", c.v, ab.byteLength, (ab as any).detached);

function makeList(...bufs: ArrayBuffer[]): ArrayBuffer[] {
  return bufs;
}
const ab2 = new ArrayBuffer(2);
const c2: any = structuredClone({ v: 2 }, { transfer: makeList(ab2) });
console.log("call list", c2.v, ab2.byteLength, (ab2 as any).detached);

const ab3 = new ArrayBuffer(2);
const withNumber: any[] = [ab3, 5];
try {
  structuredClone({ v: 1 }, { transfer: withNumber });
} catch (e: any) {
  console.log("variable non-object", e.constructor.name, JSON.stringify(e.message), ab3.byteLength, (ab3 as any).detached);
}

const ab4 = new ArrayBuffer(2);
const withObject: any[] = [ab4, { k: 1 }];
try {
  structuredClone({ v: 1 }, { transfer: withObject });
} catch (e: any) {
  console.log("variable object", e.constructor.name, JSON.stringify(e.message), ab4.byteLength, (ab4 as any).detached);
}
