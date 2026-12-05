// A declared member takes only what its slot can hold. An undeclared
// member written through `as any` now compiles to the dynamic own-property
// write (tests/corpus/any-asserted-record-member-add.ts).
interface Point {
  x: number;
}

function retype(point: Point): void {
  (point as any).x = "one";
}

retype({ x: 1 });
