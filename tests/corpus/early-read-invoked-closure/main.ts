// The reader returns the cyclic binding from inside an immediately-invoked
// closure: the closure's answer is the undefined the binding still holds
// before its declaration runs, and the function above it answers that
// undefined too. Narrowing the declared return back to number would throw on
// the way out instead of printing Node's undefined.
export var value: number = touch();

export function touch(): number {
  return (() => value)();
}

console.log(value);
