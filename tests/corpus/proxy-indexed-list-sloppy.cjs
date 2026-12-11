// A read-only indexed collection built as a Proxy by a plain factory. Its
// index and length writes go through the handler's set trap, which returns
// false: sloppy code ignores the failed write, exactly as Node does.
const items = ["alpha", "beta"];
const target = {
  length: items.length,
  item(index) {
    return index >= 0 && index < items.length ? items[index] : null;
  },
};
const list = new Proxy(target, {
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
});
console.log(list[0], list[1], list[2], list.length, list.item(1));
list[2] = "gamma";
list[0] = "omega";
list.length = 9;
console.log(list[0], list[2], list.length, items.join(","));
