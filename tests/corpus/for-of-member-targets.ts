class Box {
  value = "";
}
function run(items: string[]): void {
  const box = new Box();
  for (box.value of items) {}
  let last = "";
  for (last of items) {}
  const dict: Record<string, number> = {};
  for (dict["k"] of [1, 2]) {}
  const holder: { n: number } = { n: 0 };
  for (holder.n of [3, 4]) {}
  console.log(box.value, last, dict["k"], holder.n);
}
run(["a", "b"]);
