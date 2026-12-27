function resolved<T>(value: T): Promise<T> {
  return Promise.resolve(value);
}

let indexCalls = 0;
function nextIndex(): number {
  indexCalls++;
  return 0;
}

function dynamicIndex(): any {
  indexCalls++;
  return -1;
}

function noElements(): never[] {
  return [];
}

const looseElements: any[] = [1, 2];
const unknownElements: unknown[] = ["x", "y"];

function readAt(tuple: readonly [number, number], index: any): unknown {
  return tuple.at(index);
}

async function main(): Promise<void> {
  const mixed = await Promise.all([resolved(1), resolved("a"), resolved(true)]);
  console.log("first:", mixed.at(0));
  console.log("last:", mixed.at(-1));
  console.log("wrapped:", mixed.at(-3));
  console.log("past-end:", mixed.at(3));
  console.log("before-start:", mixed.at(-4));
  console.log("nan:", mixed.at(NaN));
  console.log("fraction:", mixed.at(0.5));
  console.log("negative-fraction:", mixed.at(-0.5));
  console.log("infinity:", mixed.at(Infinity));
  console.log("negative-infinity:", mixed.at(-Infinity));

  const fromEnd = -2;
  const past = 7;
  console.log("variable:", mixed.at(fromEnd));
  console.log("variable-past-end:", mixed.at(past));

  for (let position = 0; position < mixed.length; position++) {
    console.log("loop", position, mixed.at(position));
  }
  console.log("length-last:", mixed.at(mixed.length - 1));

  const inline = await Promise.all([resolved("x"), resolved("y")]);
  console.log("inline-first:", inline.at(0));
  console.log("inline-last:", inline.at(-1));

  const rows = await Promise.all([resolved([1, 2]), resolved([3])]);
  const firstRow = rows.at(0);
  console.log("row:", firstRow);
  console.log("row-length:", firstRow === undefined ? -1 : firstRow.length);
  console.log("row-last:", rows.at(rows.length - 1));

  const slots = await Promise.all([resolved(1), resolved(2)]);
  const alias = slots;
  const seen = slots.at(0);
  alias[0] = 42;
  console.log("read-before-write:", seen);
  console.log("read-after-write:", slots.at(0));

  const empty = await Promise.all([]);
  console.log("empty-first:", empty.at(0) === undefined ? 1 : 0);
  console.log("empty-last:", empty.at(-1) === undefined ? 1 : 0);
  console.log("empty-value:", empty.at(0), String(empty.at(-1)));
  console.log("empty-index:", empty.at(nextIndex()), indexCalls);
  const beforeDynamic = indexCalls;
  console.log("empty-dynamic-index:", empty.at(dynamicIndex()) === undefined ? 1 : 0, indexCalls - beforeDynamic);
  const neverIndex: never[] = [];
  console.log("never-dynamic-index:", neverIndex.at(dynamicIndex()) === undefined ? 1 : 0, indexCalls - beforeDynamic);
  console.log("empty-receiver:", noElements().at(0) === undefined ? 1 : 0);

  console.log("any-elements:", looseElements.at(0), looseElements.at(-1), looseElements.at(9));
  console.log(
    "unknown-elements:",
    unknownElements.at(0),
    unknownElements.at(-1),
    unknownElements.at(9),
  );
  const mutable: [number, number] = [1, 2];
  const shifting = {
    valueOf(): number {
      mutable[0] = 9;
      return 0;
    },
  };
  console.log("valueof-index:", readAt(mutable, shifting), mutable[0]);
}
void main();
