// A dynamic `.next` read keeps its own nullish behavior: the plain read throws
// on a nullish receiver and the optional read answers undefined, whichever
// order the compiler sees them in.

function plainThenOptional(a, b) {
  let plain;
  try {
    plain = typeof a.next;
  } catch (error) {
    plain = error.name;
  }
  console.log(plain, typeof b?.next !== "function");
}

function optionalThenPlain(a, b) {
  const optional = typeof b?.next !== "function";
  let plain;
  try {
    plain = typeof a.next;
  } catch (error) {
    plain = error.name;
  }
  console.log(optional, plain);
}

plainThenOptional(undefined, undefined);
optionalThenPlain(undefined, undefined);
plainThenOptional({ next: 1 }, { next: 1 });
optionalThenPlain({ next: 1 }, { next: 1 });
