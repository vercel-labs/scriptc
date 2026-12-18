class Box {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  get double(): number {
    return this.value * 2;
  }
  add(delta: number): number {
    this.value += delta;
    return this.value;
  }
}
function untyped(value: any): void {
  console.log(value.double);
}
const box = new Box(1);
untyped(box);
console.log(box.add(2), box.double);
