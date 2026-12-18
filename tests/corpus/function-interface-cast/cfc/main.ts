// The standard library's `Function` interface names a value callable with
// any arguments; the checked-dynamic value carries the call.
function invoke(value: unknown, arg: number): unknown {
  const fn = value as Function;
  return fn(arg);
}

console.log(String(invoke((x: number) => x + 1, 41)));
console.log(String(invoke((x: number) => x * 2, 21)));
