// A class instance whose hierarchy keeps an integrity word answers every
// name through its checked view: the extras fast path is off for it, so
// preventExtensions, seal and freeze still apply to the members a dynamic
// store added, and the strict-mode refusals keep Node's TypeError.
export {};

function report(run: () => void): void {
  try {
    run();
    console.log("no error");
  } catch (e) {
    console.log(e instanceof TypeError ? "TypeError" : (e as Error).name);
  }
}

class Cell {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
}

const cell: any = new Cell(1);
cell.note = "kept";
console.log(Object.keys(cell).join(","), JSON.stringify(cell));
console.log(Object.isExtensible(cell), Object.isSealed(cell), Object.isFrozen(cell));

Object.preventExtensions(cell);
console.log(Object.isExtensible(cell), Object.isSealed(cell));
report(() => {
  cell.other = 1;
});
cell.note = "rewritten";
console.log(cell.note, Object.keys(cell).join(","), JSON.stringify(cell));

Object.seal(cell);
console.log(Object.isSealed(cell), Object.isFrozen(cell));
report(() => {
  delete cell.note;
});
report(() => {
  delete cell.value;
});
console.log(cell.note, cell.value, JSON.stringify(cell));

Object.freeze(cell);
console.log(Object.isFrozen(cell));
report(() => {
  cell.note = "frozen";
});
report(() => {
  cell.value = 2;
});
console.log(cell.note, cell.value, Object.keys(cell).join(","), JSON.stringify(cell));

// A second instance of the same class keeps the state it took itself.
const loose: any = new Cell(3);
loose.note = "loose";
console.log(Object.isExtensible(loose), Object.keys(loose).join(","), JSON.stringify(loose));
delete loose.note;
console.log("note" in loose, JSON.stringify(loose), Object.isFrozen(cell));
