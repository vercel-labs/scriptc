function resolved<T>(value: T): Promise<T> {
  return Promise.resolve(value);
}

let receiverCalls = 0;
function pair(): [number, string] {
  receiverCalls++;
  return [1, "a"];
}

const held: [number, string] = [1, "a"];
function changeHeld(): number {
  held[0] = 9;
  return 3;
}

async function main(): Promise<void> {
  const mixed = await Promise.all([resolved(1), resolved("a")]);
  const copy = mixed.concat();
  console.log("copy:", copy);
  console.log("copy-length:", copy.length);
  console.log("copy-last:", copy.at(-1));

  console.log("array:", mixed.concat([2, 3]));
  console.log("value:", mixed.concat(9));
  console.log("mixed:", mixed.concat([2], "b", 3));
  console.log("empty:", mixed.concat([]));

  const names = await Promise.all([resolved("one"), resolved("two")]);
  console.log("string:", names.concat("three"));

  const rows: [number[], string] = [[1], "a"];
  console.log("nested:", rows.concat([[9, 10]]));

  const chained = mixed.concat([2, 3]).join("-");
  console.log("chained:", chained);

  const fresh = names.concat("three");
  names[0] = "changed";
  console.log("fresh:", fresh[0], fresh.length);
  fresh[0] = "edited";
  console.log("edited:", fresh[0], fresh.length);

  const inline = await Promise.all([resolved("x"), resolved("y")]);
  console.log("inline:", inline.concat("cd"));

  const numbers = await Promise.all([resolved(1), resolved(2), resolved(3)]);
  const total = numbers.concat(4).reduce((sum, value) => sum + value, 0);
  console.log("total:", total);

  console.log("receiver-once:", pair().concat(3), receiverCalls);
  console.log("arguments-first:", held.concat(changeHeld())[0], held[0]);

  const other: [number, string] = [2, "b"];
  console.log("tuple-argument:", mixed.concat(other), mixed.concat(other).length);
  const grid: [[number, number], [number, number]] = [[1, 2], [3, 4]];
  console.log("nested-tuple-argument:", grid.concat([5, 6]), grid.concat([5, 6]).length);
  const cells: [number[], number[]] = [[1], [2]];
  const moreCells: [number[], number[]] = [[3], [4]];
  const spreadCells = cells.concat(moreCells);
  console.log("tuple-argument-identity:", spreadCells[2] === moreCells[0], spreadCells.length);

  const target: [number, string] = [1, "a"];
  const late: [number, number] = [2, 3];
  function changeLate(): number {
    late[0] = 9;
    return 4;
  }
  const lateResult = target.concat(late, changeLate());
  console.log("tuple-argument-mutation:", lateResult, lateResult.length, late[0]);

  const arrayValued = await Promise.all([Promise.resolve(2), Promise.resolve(3)]);
  console.log("array-valued-argument:", target.concat(arrayValued), target.concat(arrayValued).length);
  const rowList: [number, string][] = [[2, "b"]];
  console.log("indexed-argument:", target.concat(rowList[0]), target.concat(rowList[0]).length);
  const emptyRows: [number, string][] = [];
  const absentRow = target.concat(emptyRows[0]);
  console.log("indexed-absent-argument:", absentRow, absentRow.length);
  const bound = target.concat(emptyRows[0]);
  console.log("indexed-absent-bound:", bound.length, bound[2] === undefined ? 1 : 0);
}
void main();
