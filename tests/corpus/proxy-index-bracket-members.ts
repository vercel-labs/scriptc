// Bracket reads of DECLARED members of a Proxy-backed numeric-index
// interface keep the member's type; only keys the index signature answers
// take the index value type. `list["length"]` is a number, `list["item"]`
// the method, and an index key the item type.
interface Item {
  name: string;
}
interface ItemList {
  readonly [index: number]: Item;
  readonly length: number;
  item(index: number): Item | null;
}

function make(items: Item[]): ItemList {
  const target = {
    length: items.length,
    item: (index: number) => (index >= 0 && index < items.length ? items[index]! : null),
  };
  return new Proxy(target, {
    get(t, key, receiver) {
      const index = typeof key === "string" ? Number(key) : NaN;
      if (Number.isInteger(index) && String(index) === key) {
        return index < items.length ? items[index] : undefined;
      }
      return Reflect.get(t, key, receiver);
    },
  }) as ItemList;
}

const list = make([{ name: "a" }, { name: "b" }]);
const length: number = list["length"];
const second: string | undefined = list["item"](1)?.name;
console.log(length, second, list[0]?.name, list[2], list["length"] + 1);
