// A spelled length past the dense limit on an array-typed field grows a
// sparse checked array: the build must keep the sparse-array support a large
// literal length selects.
class Bin {
  slots: unknown[] = [];
}

const bin = new Bin();
bin.slots.length = 1_500_000;
console.log("sparse", bin.slots.length, 1_499_999 in bin.slots, bin.slots[1_499_999]);
