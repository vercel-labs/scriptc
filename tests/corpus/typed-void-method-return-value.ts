class Counter {
  answer(): void {
    return 7 as never;
  }
}
const counter = new Counter();
console.log(counter.answer());
