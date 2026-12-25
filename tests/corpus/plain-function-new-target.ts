// A plain function the program never constructs and never hands on reads
// new.target as undefined inside every call it can make, as Node does.
function F(this: unknown): boolean {
  return new.target === undefined;
}

function twice(): boolean {
  return F.call(null);
}

console.log(F.call(null), twice(), F());

// Returned to a caller that only calls it: every caller the program has
// calls the value, so its new.target stays undefined.
function make(): () => boolean {
  function inner(): boolean {
    return new.target === undefined;
  }
  return inner;
}

const made = make();

console.log(made(), make()());
