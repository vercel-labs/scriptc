// For-await over a compiled async generator whose loop head writes through a
// throwing setter: AsyncIteratorClose runs the generator's return(), so its
// finally observes the close before the throw propagates. A generator left
// suspended here leaks its frames (visible under the sanitizer).
class Box {
  set x(value: number) {
    throw new Error(`setter ${value}`);
  }
}
async function* numbers() {
  try {
    yield 1;
    yield 2;
  } finally {
    console.log("closed");
  }
}
async function main() {
  const box = new Box();
  try {
    for await (box.x of numbers()) {
    }
  } catch (error) {
    console.log("caught", (error as Error).message);
  }
  console.log("end");
}
void main();
