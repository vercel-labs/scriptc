// An untyped npm package's own wildcard writes reach the values the package
// holds, not the application's classes: Queue must stay static.
import { Ledger } from "stub-marked";

class Queue {
  private items: string[] = [];
  push(item: string): void {
    this.items.push(item);
  }
  next(): string | undefined {
    return this.items.shift();
  }
}

console.log(new Ledger().record("# hi").length);
const queue = new Queue();
queue.push("a");
queue.push("b");
queue.push("c");
console.log(queue.next(), queue.next(), queue.next(), queue.next());
