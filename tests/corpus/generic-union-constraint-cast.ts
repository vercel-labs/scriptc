// A generic function whose cast target unions its type parameter with
// record arms sharing a discriminant (`T | CollectionGroup<T> |
// CollectionSeparator`), instantiated at a union of object shapes: the
// union's discriminant must not claim arms it has no case for (that was
// SC9001 "missing discriminant for record arm"). Differential vs Node.

interface CollectionItem {
  value: string;
  label: string;
  disabled?: boolean;
  keywords?: readonly string[];
}

interface CollectionGroup<Item extends CollectionItem = CollectionItem> {
  type: "group";
  label?: string;
  items: readonly Item[];
}

interface CollectionSeparator {
  type: "separator";
}

type EntryOf<Item extends CollectionItem> = Item | CollectionGroup<Item> | CollectionSeparator;

function make<Item extends CollectionItem>(items: readonly Item[]) {
  const entries = () => items as readonly EntryOf<Item>[];
  return { entries, source: items };
}

const items = [
  { value: "a", label: "A" },
  { value: "b", label: "B", disabled: true },
];
const collection = make(items);
const list = collection.entries();
console.log(list.length);
const first = list[0];
if (first !== undefined && "value" in first) {
  console.log(first.value, first.label, first.disabled === true);
}
const last = list[list.length - 1];
if (last !== undefined && "value" in last) {
  console.log(last.value, last.label, last.disabled === true);
}
console.log(collection.source.length, collection.source[0]!.value);
