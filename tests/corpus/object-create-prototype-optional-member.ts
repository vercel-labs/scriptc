// A class's optional member read through an Object.create prototype binding:
// the binding is checked-dynamic, so the read converts the dyn value into the
// member's declared type. An optional member is `number | undefined` already;
// arming it with undefined again would build `undefined | number | undefined`,
// which no checked conversion accepts (a compile-time SC1100).
class Point { x?: number; y?: number; }
const made = Object.create(Point.prototype);
made.x = 3;
made.y = 4;
console.log("point", made.x, made.y, made.x! + made.y!);
made.x = 10;
console.log("point2", made.x, made.y);
const bare = Object.create(Point.prototype);
console.log("bare", bare.x, bare.y);
