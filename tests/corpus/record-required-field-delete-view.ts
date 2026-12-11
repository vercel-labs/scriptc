// Deleting a required field through a record's untyped view removes it from
// the view, as Node removes it from the object; a later write adds it back
// at the end of the key order. A typed read of the field still answers the
// record's value.
type Point = { x: number; y: number };

const point: Point = { x: 1, y: 2 };
const view = point as any;
console.log("x" in view, Object.keys(view).join(","), view.x, point.y);
delete view.x;
console.log("x" in view, Object.keys(view).join(","), view.x, point.y);
view.x = 5;
console.log("x" in view, Object.keys(view).join(","), view.x, point.x);
