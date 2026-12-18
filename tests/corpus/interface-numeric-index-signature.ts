// An interface with a numeric index signature holds a plain object or a
// Proxy built by a factory. Reads are ordinary property gets (a missing
// index answers undefined), and the Proxy's traps stay the value's own.
interface Item {
  name: string;
}
interface ItemList {
  readonly [index: number]: Item;
  readonly length: number;
  item(index: number): Item | null;
}

function makePlain(items: Item[]): ItemList {
  const list: ItemList = {
    length: items.length,
    item: (index: number) => (index >= 0 && index < items.length ? items[index]! : null),
    0: items[0]!,
    1: items[1]!,
  };
  return list;
}

function makeProxy(items: Item[]): ItemList {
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
    set() {
      return false;
    },
  }) as ItemList;
}

for (const list of [makePlain([{ name: "plain-a" }, { name: "plain-b" }]), makeProxy([{ name: "proxy-a" }, { name: "proxy-b" }])]) {
  console.log(list.length, list[0]?.name, list[1]?.name, list[2], list.item(1)?.name);
}
const proxied = makeProxy([{ name: "kept" }]);
console.log(proxied[0]?.name, proxied.length);
