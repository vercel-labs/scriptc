function atAny(view: Uint8Array, index: any): number | undefined {
  return view.at(index);
}

// Detached buffer throws TypeError before ToIntegerOrInfinity(index) runs.
const ab1 = new ArrayBuffer(4);
const u1 = new Uint8Array(ab1);
u1.set([10, 20, 30, 40]);
ab1.transfer();
let sideEffect = false;
try {
  atAny(u1, {
    valueOf() {
      sideEffect = true;
      return 0;
    },
  });
  console.log("detached: no throw");
} catch (e: any) {
  console.log("detached:", e.constructor.name, e.message, "sideEffect:", sideEffect);
}

// Resizable buffer shrunk inside valueOf answers undefined.
const ab2 = new ArrayBuffer(4, { maxByteLength: 8 });
const u2 = new Uint8Array(ab2);
u2.set([10, 20, 30, 40]);
console.log(
  "shrink-oob:",
  atAny(u2, {
    valueOf() {
      ab2.resize(1);
      return -1;
    },
  }),
);

// Resizable buffer grown inside valueOf resolves against the captured length.
const ab3 = new ArrayBuffer(4, { maxByteLength: 8 });
const u3 = new Uint8Array(ab3);
u3.set([10, 20, 30, 40]);
console.log(
  "grow-captured:",
  atAny(u3, {
    valueOf() {
      ab3.resize(6);
      u3[5] = 99;
      return -1;
    },
  }),
);

// Detach inside valueOf answers undefined.
const ab4 = new ArrayBuffer(4);
const u4 = new Uint8Array(ab4);
u4.set([10, 20, 30, 40]);
console.log(
  "detach-in-valueof:",
  atAny(u4, {
    valueOf() {
      ab4.transfer();
      return 0;
    },
  }),
);

// Out-of-bounds view over a shrunk resizable ArrayBuffer throws TypeError.
const ab5 = new ArrayBuffer(4, { maxByteLength: 8 });
const u5 = new Uint8Array(ab5, 2, 2);
ab5.resize(1);
try {
  u5.at(0);
  console.log("oob-view: no throw");
} catch (e: any) {
  console.log("oob-view:", e.constructor.name, e.message);
}
