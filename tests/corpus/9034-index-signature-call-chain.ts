// A member read through a constant-index chain the stability analysis cannot
// name (`table[key].value`) is not proven stable: a call between the guard
// and the use may have replaced it, so the read keeps the stored union and
// answers the value the container holds now.
type Row = { value: string | number };

const key = "a";
const table: { [name: string]: Row } = { a: { value: 1 } };

function replace(): void {
  table[key].value = "changed";
}

if (typeof table[key].value === "number") {
  replace();
  console.log("chain", typeof table[key].value);
}
