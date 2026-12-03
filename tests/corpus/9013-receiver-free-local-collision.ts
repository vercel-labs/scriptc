// Receiver-free closure provenance is per binding, not per local id. The two
// factories below both name a closure local `cb`; the first one never reads
// `this`, the second one does. The second adapter must still pass the call
// receiver, or its `this` is undefined where Node binds the object.
type Slot = { tag: string; run: (n: number) => number };

function makeFree(): Slot {
  function cb(n: number, extra?: string): number {
    return n + (extra?.length ?? 0) + 1;
  }
  return { tag: "free", run: cb };
}

function makeReader(): Slot {
  const cb = function (this: Slot, n: number, extra?: string): number {
    return this.tag.length + n + (extra?.length ?? 0);
  };
  return { tag: "auth", run: cb };
}

const free = makeFree();
const slot = makeReader();
console.log(free.run(1), slot.run(1));
