// A record copy the program observes through both layouts: the compiler plans
// a record view for it, and the width-copies pass then probes every
// expression of the program for the copy-helper calls it rewrites. The probe
// must be an identity lookup (native-compiler-view-cast.test.ts).
type Narrow = { a: number };
type Wide = { a: number; b: number };

function read(w: Narrow): number {
  return w.a;
}

const wide: Wide = { a: 1, b: 2 };
const narrow: Narrow = wide;
console.log("read", read(narrow));
narrow.a = 3;
console.log("wide", wide.a, "narrow", narrow.a);
