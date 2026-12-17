// A literal key naming no declared field is a pure overflow write: the
// record's declared fields need not match its index-signature value type.
interface Bag {
  a: number;
  [key: string]: string | number;
}
const bag: Bag = { a: 1 };
const values: (string | number)[] = ["v"];
for (bag["extra"] of values) {
  console.log("body", bag["extra"]);
}
console.log("after", bag.a, bag["extra"]);
