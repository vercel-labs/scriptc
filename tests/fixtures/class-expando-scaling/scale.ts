// An expando property of a class instance held in an untyped value, read and
// written repeatedly: each access answers from the instance's property bag
// instead of rebuilding the instance's checked view and committing it back.
// Usage: scale <instances> <reads>
class Item {
  id: number;
  label: string;
  constructor(id: number, label: string) {
    this.id = id;
    this.label = label;
  }
}

const count = Number(process.argv[2]);
const reads = Number(process.argv[3]);
const items: any[] = [];
for (let i = 0; i < count; i++) {
  const item: any = new Item(i, "item");
  item.extra = i;
  items.push(item);
}
const started = performance.now();
let total = 0;
for (let i = 0; i < reads; i++) {
  const item = items[i % count];
  if (item.extra >= 0) total++;
  item.extra = i;
}
console.log(
  JSON.stringify({ count, reads, total, ms: Math.round(performance.now() - started) }),
);
