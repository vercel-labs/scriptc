// An Array subclass's method read as a value: an own property added later
// shadows it, and deleting that property restores the method.
class Bag extends Array<number> {
  peek(): number {
    return this.length;
  }
}
const bag: any = new Bag();
bag.push(1);
bag.push(2);
console.log("method", typeof bag.peek, bag.peek === Bag.prototype.peek, bag.peek());
bag.peek = 7;
console.log("shadowed", bag.peek === 7, typeof bag.peek);
delete bag.peek;
console.log("restored", typeof bag.peek, bag.peek());
