// An `any`/`unknown` value asserted to a method-only interface may hold a
// structural implementation. The assertion bypasses the flow checks, so the
// interface keeps the checked view instead of a native class union.
interface Op {
  run(): number;
}

class Impl implements Op {
  run(): number {
    return 1;
  }
}

function go(op: Op): number {
  return op.run();
}

let untyped: any = { run: (): number => 2 };
const assertedAny = untyped as Op;

let unknownValue: unknown = { run: (): number => 3 };
const assertedUnknown = unknownValue as Op;

console.log(go(new Impl()), go(assertedAny), go(assertedUnknown));
