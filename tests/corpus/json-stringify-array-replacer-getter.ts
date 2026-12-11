// An array replacer names keys that JSON.stringify Gets on the value, so a
// class's prototype getter named there runs (Node: {"label":"x1","id":1}).
// The consumer classification must not treat JSON.stringify as own-fields
// just because it usually is.
class Row {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
  get label(): string {
    return "x" + this.id;
  }
}
const row: any = new Row(1);
console.log(JSON.stringify(row, ["label", "id"]));
console.log(JSON.stringify(row, ["id"]));
