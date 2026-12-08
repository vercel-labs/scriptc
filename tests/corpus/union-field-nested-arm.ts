// A union field read whose arm types include a field that is itself a union
// joins the field types flat, not as a nested union.
class Text {
  value: string | undefined = "text";
}
class Count {
  value: number = 1;
}
function readClass(receiver: Text | Count): string | number | undefined {
  return receiver.value;
}
type Row = { value: string | undefined } | { value: number };
function readRecord(receiver: Row): string | number | undefined {
  return receiver.value;
}
console.log(typeof readClass(new Text()), readClass(new Text()));
console.log(typeof readClass(new Count()), readClass(new Count()));
const textRow: Row = { value: "row" };
const countRow: Row = { value: 2 };
console.log(typeof readRecord(textRow), readRecord(textRow));
console.log(typeof readRecord(countRow), readRecord(countRow));
