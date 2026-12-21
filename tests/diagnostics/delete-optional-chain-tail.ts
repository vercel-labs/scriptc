// A `delete` of an optional chain's tail keeps its fence. `recv?.child[key]`
// answers `true` without evaluating the key when `recv` is nullish, and throws
// ToObject's TypeError when `recv` is there and its child is undefined, so the
// delete's answer belongs to the chain rather than to the runtime delete entry:
// a `?.` anywhere in the target refuses, not only one on the receiver.
function dropTail(recv: any, key: () => string): boolean {
  return delete recv?.child[key()];
}

function dropTailDot(recv: any): boolean {
  return delete recv?.child;
}

const present: any = { child: { k: 1 } };
console.log(dropTail(present, () => "k"), dropTailDot(present));
console.log(dropTail(null, () => "k"), dropTailDot(null));

// A present receiver whose child is undefined does not short-circuit: the
// chain's tail throws ToObject's TypeError, which the runtime delete entry
// would report from the wrong operand.
const missingChild: any = { child: undefined };
try {
  console.log(dropTail(missingChild, () => "k"));
} catch (error: any) {
  console.log(error.name, error.message);
}
