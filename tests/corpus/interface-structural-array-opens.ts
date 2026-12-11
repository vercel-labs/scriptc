// An inferred array of plain structural implementations is a valid Op[].
// The interface cannot be stored as the native union of its compiled
// classes: a structural element is not one of them, so the checked view
// stays.
interface Op {
  run(): number;
}

class Impl implements Op {
  run(): number {
    return 1;
  }
}

function sum(ops: Op[]): number {
  let total = 0;
  for (const op of ops) total += op.run();
  return total;
}

const structural = [{ run: (): number => 2 }, { run: (): number => 3 }];
console.log(sum([new Impl()]), sum(structural));
