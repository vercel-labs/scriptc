// for...of over an untyped array (parsed from JSON) whose body converts that same array to a
// checked tuple or typed array. The conversion can make the array one object
// with the typed value it builds, in place, while the loop is still stepping
// it: every later step must still read the array's elements and length, as
// they do in Node, never the converted value's fields.

type Point = { x: number; y: number };

// A tuple conversion on the first step, read on every later one.
function tupleOnFirstStep(): void {
  const items: any = JSON.parse("[1, 2, 3]");
  const seen: string[] = [];
  for (const item of items) {
    if (item === 1) {
      const fixed: [number, number, number] = items;
      seen.push("tuple:" + fixed.length);
    }
    seen.push(String(item));
  }
  console.log(seen.join(" "), items.length);
}

// A tuple conversion in the middle of the loop, with elements of a record
// type so the converted value holds more than numbers.
function tupleMidLoop(): void {
  const points: any = JSON.parse('[{"x":1,"y":2},{"x":3,"y":4},{"x":5,"y":6},{"x":7,"y":8}]');
  const sums: number[] = [];
  for (const point of points) {
    if (point.x === 3) {
      const quad: [Point, Point, Point, Point] = points;
      sums.push(quad[0].x + quad[3].y);
    }
    sums.push(point.x + point.y);
  }
  console.log(sums.join(","), points.length);
}

// The conversion runs on every step.
function tupleEveryStep(): void {
  const pair: any = JSON.parse('["a", "b"]');
  let out = "";
  for (const letter of pair) {
    const fixed: [string, string] = pair;
    out += letter + fixed[1];
  }
  console.log(out);
}

// A typed array conversion keeps the array an array: later steps read it
// through the typed value, pushes included.
function typedArrayMidLoop(): void {
  const values: any = JSON.parse("[10, 20, 30]");
  const seen: number[] = [];
  for (const value of values) {
    if (value === 10) {
      const typed: number[] = values;
      typed.push(40);
    }
    seen.push(value);
  }
  console.log(seen.join(","), values.length);
}

// Leaving the loop early after the conversion closes the iterator at the
// right position.
function tupleThenBreak(): void {
  const items: any = JSON.parse("[1, 2, 3, 4]");
  const seen: number[] = [];
  for (const item of items) {
    if (item === 2) {
      const fixed: [number, number, number, number] = items;
      seen.push(fixed[3]);
    }
    if (item === 3) break;
    seen.push(item);
  }
  console.log(seen.join(","));
}

// A conversion inside a callback the loop body calls.
function tupleInCallback(): void {
  const items: any = JSON.parse("[5, 6, 7]");
  const seen: number[] = [];
  const convert = (source: any): number => {
    const fixed: [number, number, number] = source;
    return fixed.length;
  };
  for (const item of items) {
    seen.push(item);
    if (item === 5) seen.push(convert(items));
  }
  console.log(seen.join(","));
}

tupleOnFirstStep();
tupleMidLoop();
tupleEveryStep();
typedArrayMidLoop();
tupleThenBreak();
tupleInCallback();
