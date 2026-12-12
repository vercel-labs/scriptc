// A plain function the program never constructs and never hands on reads
// new.target as undefined inside every call it can make, as Node does.
function F(this: unknown): boolean {
  return new.target === undefined;
}

function twice(): boolean {
  return F.call(null);
}

console.log(F.call(null), twice(), F());
