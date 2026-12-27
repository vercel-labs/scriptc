// A binding initialized from a missing element keeps the absent value at an
// ordinary read. The checker types the binding by the element type (no
// undefined), and a negative typeof guard admits undefined at runtime, so
// reading the narrowed arm must not reject the stored absent value.
function read(xs: (string | number)[]): void {
  const x = xs[0];
  if (typeof x !== "number") console.log("value", x);
}

read([]);
read(["s"]);
read([2]);

function readTyped(xs: (string | number)[]): string | undefined {
  const x = xs[0];
  if (typeof x !== "string") return undefined;
  return x;
}

console.log(readTyped([]));
console.log(readTyped(["s"]));
console.log(readTyped([2]));
