// An own property written through an untyped reference shadows an Array
// subclass's method of the same name: the write lands in the array's own
// property table, the read answers that property instead of the prototype
// method, and deleting it reveals the method again.
class Entry {
  tag: string = "x";
}
class List extends Array<Entry> {
  item(index: number): Entry | null {
    return index >= 0 && index < this.length ? this[index]! : null;
  }
}

const list: any = new List();
const entry = new Entry();
list.push(entry);
console.log("method", list.item(0) === entry);

list.item = "pass";
console.log("shadow", list.item);
console.log(
  "own",
  Object.prototype.hasOwnProperty.call(list, "item"),
  "item" in list,
  list.length,
);

list["item"] = "again";
console.log("computed", list.item);

delete list.item;
console.log("deleted", typeof list.item, list.item(0) === entry);
