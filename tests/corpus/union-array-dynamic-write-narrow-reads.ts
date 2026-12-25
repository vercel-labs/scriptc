// An A[] converted to (A | B)[] keeps one array under both names in an
// optimized build. Stores through a dynamic view of the wide name (an `any[]`
// parameter, Array.prototype.push.call, Reflect.set) are stores the
// conversion cannot see, so the array stays shared and holds a B where the
// narrow name can read. Each narrow read below reads a slot that holds an A:
// it is checked and reads as an A. A narrow read of a slot holding a B stops
// at the element guard instead of reading the B as an A
// (packages/compiler/test/retargeted-array-reads.test.ts), so this program
// never makes one. It also prints nothing that tells the shared array from a
// copy (narrow lengths, wide reads after a narrow removal), so a build that
// copies at the conversion prints the same. Differential vs Node.

interface A {
  a: number;
}

interface B {
  b: string;
}

class Circle {
  radius: number;
  constructor(radius: number) {
    this.radius = radius;
  }
}

class Square {
  side: number;
  constructor(side: number) {
    this.side = side;
  }
}

function label(entry: A | B): string {
  return "b" in entry ? `b:${entry.b}` : `a:${entry.a}`;
}

function append(values: any[], value: any): void {
  values.push(value);
}

const narrow: A[] = [{ a: 1 }, { a: 2 }];
const wide: (A | B)[] = narrow;

append(wide, { b: "pushed" });
Array.prototype.push.call(wide, { a: 3 });
Reflect.set(wide, 4, { b: "set" });
console.log("wide", wide.length, wide.map(label).join(","));

// Narrow reads of slots that hold an A: indexed, a local, at(), a
// destructuring and a counted loop.
console.log("indexed", narrow[0]!.a, narrow[1]!.a);
const first = narrow[0];
if (first !== undefined) console.log("local", first.a);
console.log("at", narrow.at(0)!.a, narrow.at(1)!.a);
const [x, y] = narrow;
console.log("destructured", x!.a, y!.a);
let sum = 0;
for (let i = 0; i < 2; i++) sum += narrow[i]!.a;
console.log("loop", sum);

// Removals: the wide name pops the B that Reflect.set stored; the narrow name
// pops the A it pushed and shifts the A at the front.
const popped = wide.pop();
console.log("wide pop", popped === undefined ? "none" : label(popped));
narrow.push({ a: 9 });
console.log("narrow pop", narrow.pop()!.a, "narrow shift", narrow.shift()!.a);
console.log("narrow read", narrow[0]!.a);

// The same through a class union.
const circles: Circle[] = [new Circle(1), new Circle(2)];
const shapes: (Circle | Square)[] = circles;
append(shapes, new Square(5));
console.log("shapes", shapes.length);
for (const shape of shapes)
  console.log(shape instanceof Square ? `square ${shape.side}` : `circle ${shape.radius}`);
console.log("circle reads", circles[0]!.radius, circles[1]!.radius);
