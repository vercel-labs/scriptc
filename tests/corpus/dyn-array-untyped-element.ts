// A typed number array receives a checked-dynamic object through an untyped
// alias. The element is stored as a foreign value and released when the
// array dies; the object's producer links the dynamic object unit.
const numbers: number[] = [1, 2];
const untyped: any = numbers;
untyped.push({ tag: "x" });
console.log(numbers.length);
