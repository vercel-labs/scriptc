// A method read as a value from an Array subclass instance, repeated: each
// read must not rebuild the whole array to see whether an own property
// shadows the method. Usage: scale <elements> <reads>
class Bag extends Array<number> {
  peek(): number {
    return this.length;
  }
}
const bag: any = new Bag();
const count = Number(process.argv[2]);
const reads = Number(process.argv[3]);
for (let i = 0; i < count; i++) bag.push(i);
const started = performance.now();
let found = 0;
for (let i = 0; i < reads; i++) {
  const method = bag.peek;
  if (typeof method === "function") found++;
}
console.log(JSON.stringify({ count, reads, found, ms: Math.round(performance.now() - started) }));
